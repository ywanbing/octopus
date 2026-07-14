# 设置界面分类化改版实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 将现有单页设置重构为 A 方案风格的四分类界面，并让网络、下载源和翻译分别保存且不会覆盖其他分类。

**Architecture:** Rust 设置模块提供三个分类级原子保存入口，均在同一保存锁内读取最新持久化记录、替换目标分类、验证完整候选状态并更新数据库与运行时服务。React 设置页由一个编排组件管理分类、基线、草稿和未保存切换对话框，各分类面板只负责本分类字段；纯函数集中处理脏状态、重置和请求映射。

**Tech Stack:** Tauri 2、Rust、Tokio、SQLite、React 18、TypeScript、TanStack Query、Ant Design 5、Vitest、Testing Library、CSS。

## Global Constraints

- 设计规格：`docs/superpowers/specs/2026-07-12-settings-page-design.md`。
- 全局深色活动栏继续只提供“项目”和“设置”，不得改变项目、Release、同步或下载流程。
- 设置分类固定为常规、网络、下载源和翻译；分类栏顶部不得显示“Octopus”或“设置”标题。
- 常规语言继续即时生效；网络、下载源和翻译分别保存，不增加自动保存。
- 离开有未保存修改的分类前，必须提供“保存并切换 / 放弃修改 / 取消”。
- 所有分类保存共用现有 `settings_save_lock`，并返回完整 canonical `SettingsView`。
- 不保留旧 `SaveSettingsRequest`、`save_settings` Tauri 命令或前端 `saveSettings` 兼容层；全部调用方一次性迁移。
- 所有 Git 提交信息必须使用中文。
- 触控目标不小于 44×44 CSS 像素；错误、状态和选中态不得只依赖颜色。

## 文件结构

**后端修改**

- `src-tauri/src/settings/mod.rs`：分类请求类型、分类验证、保存锁内的候选状态持久化。
- `src-tauri/src/lib.rs`：三个 Tauri 分类保存命令及命令注册。
- `src-tauri/tests/settings_persistence.rs`：分类隔离、并发合并、凭据与数据库回滚测试。

**前端修改**

- `src/models/settings.ts`：三个分类请求类型，删除整体请求类型。
- `src/lib/commands.ts`：三个分类保存桥接函数，删除整体保存桥接。
- `src/i18n/messages.ts`、`src/i18n/messages.test.ts`：分类、保存、对话框和无障碍文案。
- `src/features/settings/settingsDraft.ts`：草稿类型、分类脏状态、分类重置和请求构建纯函数。
- `src/features/settings/settingsDraft.test.ts`：纯函数不变量测试。
- `src/features/settings/SettingsCategoryNav.tsx`：四分类导航。
- `src/features/settings/UnsavedSettingsDialog.tsx`：保存、放弃、取消对话框。
- `src/features/settings/GeneralSettingsPanel.tsx`：即时语言切换。
- `src/features/settings/NetworkSettingsPanel.tsx`：代理编辑与独立保存。
- `src/features/settings/MirrorSettingsPanel.tsx`：镜像列表、展开编辑、排序、删除和独立保存。
- `src/features/settings/TranslationSettingsPanel.tsx`：服务商标签页、默认服务、凭据和独立保存。
- `src/features/settings/SettingsPage.tsx`：数据加载、分类编排、保存状态和切换保护。
- `src/features/settings/SettingsPage.test.tsx`：端到端组件交互测试。
- `src/styles.css`：A 方案设置分栏、状态、响应式和焦点样式。

---

### Task 1: 后端分类级原子保存

**Files:**
- Modify: `src-tauri/src/settings/mod.rs:36-251`
- Modify: `src-tauri/tests/settings_persistence.rs:89-509,511-867`

**Interfaces:**
- Produces: `SaveNetworkSettingsRequest { proxy_url: Option<String> }`
- Produces: `SaveMirrorSettingsRequest { mirrors: Vec<MirrorSettingInput> }`
- Produces: `SaveTranslationSettingsRequest { active_translation_provider: TranslationProviderId, translation_providers: Vec<TranslationProviderInput> }`
- Produces: `save_network_settings(...) -> Result<SettingsView, SettingsError>`、`save_mirror_settings(...) -> Result<SettingsView, SettingsError>`、`save_translation_settings(...) -> Result<SettingsView, SettingsError>`
- Keeps temporarily: 旧 `SaveSettingsRequest` 和公开 `save_settings` 到 Task 4 前端切换完成；Task 4 同一提交中彻底删除，不增加新兼容层。

- [ ] **Step 1: 先写分类隔离和并发失败测试**

在 `settings_persistence.rs` 将测试导入切换为三个请求和三个保存函数，并导入 `tokio::sync::oneshot`。先增加同步数据库与运行时 fixture 的 helper。每个断言都比较保存前后的非目标字段，不只检查目标字段。再给 `MemoryCredentialStore` 增加仅用于测试的一次性阻塞钩子：`pause_next_change()` 返回 `(oneshot::Receiver<()>, oneshot::Sender<()>)`；下一次 `apply_change` 在确认已进入后等待 sender 放行。没有安装钩子时行为保持不变。

```rust
async fn install_record(harness: &Harness, settings: &SettingsRecord) {
    harness.repo.save_settings(settings).await.unwrap();
    *harness.runtime.write().await = RuntimeServices::for_tests(settings).unwrap();
}
```

```rust
#[tokio::test]
async fn network_save_changes_only_proxy_and_returns_complete_view() {
    let harness = Harness::new().await;
    let initial = record(
        Some("http://old-proxy.example:8080"),
        vec![mirror("m1", "Primary", "https://mirror.example/{url}", true, 0)],
        TranslationProviderId::LibreTranslate,
    );
    install_record(&harness, &initial).await;

    let view = harness.save_network(SaveNetworkSettingsRequest {
        proxy_url: Some("https://new-proxy.example:8443".into()),
    }).await.unwrap();
    let saved = harness.repo.get_settings().await.unwrap();

    assert_eq!(saved.proxy_url.as_deref(), Some("https://new-proxy.example:8443"));
    assert_eq!(saved.mirrors, initial.mirrors);
    assert_eq!(saved.translation_providers, initial.translation_providers);
    assert_eq!(view.mirrors[0].id, "m1");
}

#[tokio::test]
async fn mirror_save_changes_only_mirrors_and_preserves_proxy_and_translation() {
    let harness = Harness::new().await;
    let initial = record(Some("http://proxy.example:8080"), vec![], TranslationProviderId::LibreTranslate);
    install_record(&harness, &initial).await;

    harness.save_mirrors(SaveMirrorSettingsRequest {
        mirrors: vec![mirror_input(None, "Primary", "https://mirror.example/{url}", true)],
    }).await.unwrap();
    let saved = harness.repo.get_settings().await.unwrap();

    assert_eq!(saved.proxy_url, initial.proxy_url);
    assert_eq!(saved.active_translation_provider, initial.active_translation_provider);
    assert_eq!(saved.translation_providers, initial.translation_providers);
    assert_eq!(saved.mirrors.len(), 1);
    assert_eq!(saved.mirrors[0].sort_order, 0);
}

#[tokio::test]
async fn translation_save_changes_only_translation_and_preserves_network() {
    let harness = Harness::new().await;
    let initial = record(
        Some("http://proxy.example:8080"),
        vec![mirror("m1", "Primary", "https://mirror.example/{url}", true, 0)],
        TranslationProviderId::LibreTranslate,
    );
    install_record(&harness, &initial).await;
    let mut providers = provider_inputs();
    let baidu = providers.iter_mut().find(|p| p.provider_id == TranslationProviderId::Baidu).unwrap();
    baidu.app_id = Some("baidu-app".into());
    baidu.credential = Some("secret".into());

    harness.save_translation(SaveTranslationSettingsRequest {
        active_translation_provider: TranslationProviderId::Baidu,
        translation_providers: providers,
    }).await.unwrap();
    let saved = harness.repo.get_settings().await.unwrap();

    assert_eq!(saved.proxy_url, initial.proxy_url);
    assert_eq!(saved.mirrors, initial.mirrors);
    assert_eq!(saved.active_translation_provider, TranslationProviderId::Baidu);
    assert_eq!(harness.store.value(TranslationProviderId::Baidu).as_deref(), Some("secret"));
}

#[tokio::test]
async fn all_category_saves_share_one_lock_and_merge_concurrent_updates() {
    let harness = Harness::new().await;
    let (credential_change_entered, resume_credential_change) = harness.store.pause_next_change();
    let mut providers = provider_inputs();
    let baidu = providers.iter_mut().find(|p| p.provider_id == TranslationProviderId::Baidu).unwrap();
    baidu.app_id = Some("shared-lock-app".into());
    baidu.credential = Some("shared-lock-secret".into());

    let translation = {
        let harness = harness.clone();
        tokio::spawn(async move {
            harness.save_translation(SaveTranslationSettingsRequest {
                active_translation_provider: TranslationProviderId::Baidu,
                translation_providers: providers,
            }).await
        })
    };
    credential_change_entered.await.unwrap();

    let network = {
        let harness = harness.clone();
        tokio::spawn(async move {
            harness.save_network(SaveNetworkSettingsRequest {
                proxy_url: Some("http://merged-proxy.example:8080".into()),
            }).await
        })
    };
    let mirrors = {
        let harness = harness.clone();
        tokio::spawn(async move {
            harness.save_mirrors(SaveMirrorSettingsRequest {
                mirrors: vec![mirror_input(Some("merged"), "Merged", "https://merged.example/{url}", true)],
            }).await
        })
    };
    tokio::task::yield_now().await;
    assert!(!network.is_finished());
    assert!(!mirrors.is_finished());
    resume_credential_change.send(()).unwrap();

    translation.await.unwrap().unwrap();
    network.await.unwrap().unwrap();
    mirrors.await.unwrap().unwrap();
    let saved = harness.repo.get_settings().await.unwrap();
    assert_eq!(saved.proxy_url.as_deref(), Some("http://merged-proxy.example:8080"));
    assert_eq!(saved.mirrors[0].name, "Merged");
    assert_eq!(saved.active_translation_provider, TranslationProviderId::Baidu);
    assert_eq!(harness.store.value(TranslationProviderId::Baidu).as_deref(), Some("shared-lock-secret"));
    assert_eq!(harness.runtime_snapshot().await, routing_snapshot(&saved));
}
```

把现有凭据补偿、数据库回滚、不可用 keyring 和完整并发请求测试迁移到 `save_translation_settings` 或对应分类保存函数；删除只证明旧整体请求行为的辅助函数 `complete_request`、`assert_view_is_complete_state` 和 `record_is_complete_state`。

- [ ] **Step 2: 运行后端目标测试并确认红灯**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --test settings_persistence -- --nocapture`

Expected: 编译失败，提示 `SaveNetworkSettingsRequest`、`SaveMirrorSettingsRequest`、`SaveTranslationSettingsRequest` 和三个保存函数不存在。

- [ ] **Step 3: 实现三个请求类型和锁内读取-合并-保存流程**

在 `settings/mod.rs` 暂时保留现有 `SaveSettingsRequest`，并加入：

```rust
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveNetworkSettingsRequest { pub proxy_url: Option<String> }

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveMirrorSettingsRequest { pub mirrors: Vec<MirrorSettingInput> }

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveTranslationSettingsRequest {
    pub active_translation_provider: TranslationProviderId,
    pub translation_providers: Vec<TranslationProviderInput>,
}
```

三个公开函数必须先取得 `save_lock`，再调用 `repo.get_settings()`，从而让并发分类保存看到前一个分类已经提交的记录：

```rust
pub async fn save_network_settings<S: CredentialStore + ?Sized>(
    repo: &Repository,
    runtime: &Arc<RwLock<RuntimeServices>>,
    store: &Arc<S>,
    save_lock: &Arc<Mutex<()>>,
    request: SaveNetworkSettingsRequest,
) -> Result<SettingsView, SettingsError> {
    let _guard = save_lock.lock().await;
    let mut record = repo.get_settings().await.map_err(|_| SettingsError::SettingsSaveFailed)?;
    record.proxy_url = validate_proxy_url(request.proxy_url.as_deref()).map_err(SettingsError::InvalidSettings)?;
    persist_settings_candidate(repo, runtime, store, record, HashMap::new()).await
}

pub async fn save_mirror_settings<S: CredentialStore + ?Sized>(
    repo: &Repository,
    runtime: &Arc<RwLock<RuntimeServices>>,
    store: &Arc<S>,
    save_lock: &Arc<Mutex<()>>,
    request: SaveMirrorSettingsRequest,
) -> Result<SettingsView, SettingsError> {
    let _guard = save_lock.lock().await;
    let mut record = repo.get_settings().await.map_err(|_| SettingsError::SettingsSaveFailed)?;
    record.mirrors = validate_mirrors(request.mirrors)?;
    persist_settings_candidate(repo, runtime, store, record, HashMap::new()).await
}

pub async fn save_translation_settings<S: CredentialStore + ?Sized>(
    repo: &Repository,
    runtime: &Arc<RwLock<RuntimeServices>>,
    store: &Arc<S>,
    save_lock: &Arc<Mutex<()>>,
    request: SaveTranslationSettingsRequest,
) -> Result<SettingsView, SettingsError> {
    let _guard = save_lock.lock().await;
    let mut record = repo.get_settings().await.map_err(|_| SettingsError::SettingsSaveFailed)?;
    let (active, providers, deltas) = validate_translation(request)?;
    record.active_translation_provider = active;
    record.translation_providers = providers;
    persist_settings_candidate(repo, runtime, store, record, deltas).await
}
```

提取 `validate_mirrors` 和 `validate_translation` 时保留现有全部规则；将当前 `save_settings` 中凭据快照、有效凭据计算、默认服务校验、`RuntimeServices::build_with_coordinator`、凭据补偿、数据库写入、运行时替换和 `SettingsView` 构建移动到：

```rust
async fn persist_settings_candidate<S: CredentialStore + ?Sized>(
    repo: &Repository,
    runtime: &Arc<RwLock<RuntimeServices>>,
    store: &Arc<S>,
    record: SettingsRecord,
    deltas: HashMap<TranslationProviderId, Option<String>>,
) -> Result<SettingsView, SettingsError>
```

该 helper 不再获取锁；调用者已经持锁。不得改变现有凭据回滚顺序或错误码。
现有 `save_settings` 在过渡期间也改为复用该 helper，保持原入口行为与测试为绿；它只存活到 Task 4 完整迁移调用方。

- [ ] **Step 4: 更新 Harness 并运行后端目标测试**

为 Harness 增加与生产函数一一对应的方法：

```rust
async fn save_network(&self, request: SaveNetworkSettingsRequest) -> Result<SettingsView, SettingsError> {
    save_network_settings(&self.repo, &self.runtime, &self.store, &self.save_lock, request).await
}

async fn save_mirrors(&self, request: SaveMirrorSettingsRequest) -> Result<SettingsView, SettingsError> {
    save_mirror_settings(&self.repo, &self.runtime, &self.store, &self.save_lock, request).await
}

async fn save_translation(&self, request: SaveTranslationSettingsRequest) -> Result<SettingsView, SettingsError> {
    save_translation_settings(&self.repo, &self.runtime, &self.store, &self.save_lock, request).await
}
```

Run: `cargo test --manifest-path src-tauri/Cargo.toml --test settings_persistence -- --nocapture`

Expected: 所有 `settings_persistence` 测试通过，包括分类隔离、并发合并和原有回滚保证。

- [ ] **Step 5: 提交后端设置边界**

```bash
git add src-tauri/src/settings/mod.rs src-tauri/tests/settings_persistence.rs
git commit -m "功能：拆分设置分类保存边界"
```

---

### Task 2: Tauri 与 TypeScript 分类命令契约

**Files:**
- Modify: `src-tauri/src/lib.rs:82-112`
- Modify: `src/models/settings.ts:29-51`
- Modify: `src/lib/commands.ts:1-16`

**Interfaces:**
- Consumes: Task 1 的三个 Rust 请求和保存函数。
- Produces alongside the existing path: `saveNetworkSettings(request)`、`saveMirrorSettings(request)`、`saveTranslationSettings(request)`，均返回完整 `Promise<Settings>`；Task 4 迁移最后调用方后再删除旧入口。

- [ ] **Step 1: 增加三个 Tauri 分类命令**

在 `src-tauri/src/lib.rs` 暂时保留 `save_settings`，并增加以下函数：

```rust
#[tauri::command]
async fn save_network_settings(request: settings::SaveNetworkSettingsRequest, state: tauri::State<'_, AppState>) -> Result<settings::SettingsView, CommandError> {
    settings::save_network_settings(&state.repo, &state.runtime, &state.credential_store, &state.settings_save_lock, request).await.map_err(Into::into)
}

#[tauri::command]
async fn save_mirror_settings(request: settings::SaveMirrorSettingsRequest, state: tauri::State<'_, AppState>) -> Result<settings::SettingsView, CommandError> {
    settings::save_mirror_settings(&state.repo, &state.runtime, &state.credential_store, &state.settings_save_lock, request).await.map_err(Into::into)
}

#[tauri::command]
async fn save_translation_settings(request: settings::SaveTranslationSettingsRequest, state: tauri::State<'_, AppState>) -> Result<settings::SettingsView, CommandError> {
    settings::save_translation_settings(&state.repo, &state.runtime, &state.credential_store, &state.settings_save_lock, request).await.map_err(Into::into)
}
```

将三个分类命令加入 `tauri::generate_handler!`；暂时保留仍被当前设置页调用的 `save_settings`，避免中间提交破坏现有界面。

- [ ] **Step 2: 增加 TypeScript 请求类型和命令函数**

在 `src/models/settings.ts` 保留现有整体请求类型及 `SaveMirrorSettings`、`SaveTranslationProviderSettings`，并增加：

```typescript
export type SaveNetworkSettingsRequest = { proxyUrl: string | null };
export type SaveMirrorSettingsRequest = { mirrors: SaveMirrorSettings[] };
export type SaveTranslationSettingsRequest = {
  activeTranslationProvider: TranslationProviderId;
  translationProviders: SaveTranslationProviderSettings[];
};
```

在 `src/lib/commands.ts` 导入三个类型并提供：

```typescript
export function saveNetworkSettings(request: SaveNetworkSettingsRequest): Promise<Settings> {
  return invoke('save_network_settings', { request });
}
export function saveMirrorSettings(request: SaveMirrorSettingsRequest): Promise<Settings> {
  return invoke('save_mirror_settings', { request });
}
export function saveTranslationSettings(request: SaveTranslationSettingsRequest): Promise<Settings> {
  return invoke('save_translation_settings', { request });
}
```

暂时保留 `saveSettings`，直到 Task 4 将唯一前端调用方与测试一次性迁移。

- [ ] **Step 3: 运行构建确认新旧契约并存且工程为绿**

Run: `npm run build`

Expected: PASS；Rust 命令桥接和当前设置页均可编译，三个新分类命令已可调用。

- [ ] **Step 4: 提交命令契约**

```bash
git add src-tauri/src/lib.rs src/models/settings.ts src/lib/commands.ts
git commit -m "重构：提供设置分类命令契约"
```

---

### Task 3: 草稿纯函数与双语文案

**Files:**
- Create: `src/features/settings/settingsDraft.ts`
- Create: `src/features/settings/settingsDraft.test.ts`
- Modify: `src/i18n/messages.ts:6-117,120-357`
- Modify: `src/i18n/messages.test.ts:15-42`

**Interfaces:**
- Produces: `SettingsCategory = 'general' | 'network' | 'mirrors' | 'translation'`
- Produces: `SettingsDraft`、`ProviderDraft`、`createSettingsDraft`、`isCategoryDirty`、`resetCategoryDraft`、`buildNetworkRequest`、`buildMirrorRequest`、`buildTranslationRequest`
- Consumes: Task 2 的三个前端请求类型。

- [ ] **Step 1: 为脏状态、重置和请求映射写失败测试**

创建 `settingsDraft.test.ts`，使用一份带两个镜像和四个服务商的 fixture，至少包含：

```typescript
it('marks only the edited persisted category dirty', () => {
  const baseline = createSettingsDraft(settingsFixture);
  expect(isCategoryDirty('general', baseline, baseline)).toBe(false);
  expect(isCategoryDirty('network', { ...baseline, proxyUrl: 'https://proxy.example' }, baseline)).toBe(true);
  expect(isCategoryDirty('mirrors', {
    ...baseline,
    mirrors: baseline.mirrors.map((mirror, index) => index === 0 ? { ...mirror, enabled: !mirror.enabled } : mirror),
  }, baseline)).toBe(true);
  expect(isCategoryDirty('translation', {
    ...baseline,
    activeTranslationProvider: 'google',
  }, baseline)).toBe(true);
});

it('resets only the requested category', () => {
  const baseline = createSettingsDraft(settingsFixture);
  const edited = {
    ...baseline,
    proxyUrl: 'https://edited.example',
    mirrors: baseline.mirrors.map((mirror) => ({ ...mirror, enabled: false })),
  };
  const reset = resetCategoryDraft('network', edited, baseline);
  expect(reset.proxyUrl).toBe(baseline.proxyUrl);
  expect(reset.mirrors).toEqual(edited.mirrors);
});

it('builds category requests without unrelated fields', () => {
  const draft = createSettingsDraft(settingsFixture);
  expect(buildNetworkRequest(draft)).toEqual({ proxyUrl: draft.proxyUrl });
  expect(buildMirrorRequest(draft)).toEqual({
    mirrors: draft.mirrors.map(({ id, name, urlTemplate, enabled }) => ({ id, name, urlTemplate, enabled })),
  });
  expect(buildTranslationRequest(draft)).not.toHaveProperty('proxyUrl');
  expect(buildTranslationRequest(draft)).not.toHaveProperty('mirrors');
});
```

- [ ] **Step 2: 运行纯函数测试并确认红灯**

Run: `npm test -- src/features/settings/settingsDraft.test.ts`

Expected: FAIL，模块 `./settingsDraft` 不存在。

- [ ] **Step 3: 实现纯函数，不用 JSON 序列化比较**

`settingsDraft.ts` 导出以下类型并使用字段级比较，避免每次渲染分配 JSON 字符串：

```typescript
export type SettingsCategory = 'general' | 'network' | 'mirrors' | 'translation';
export type PersistedSettingsCategory = Exclude<SettingsCategory, 'general'>;
export type ProviderDraft = TranslationProviderSettings & { credential: string; clearCredential: boolean };
export type MirrorDraft = MirrorSettings & { clientKey: string };
export type SettingsDraft = {
  proxyUrl: string;
  mirrors: MirrorDraft[];
  activeTranslationProvider: TranslationProviderId;
  translationProviders: ProviderDraft[];
};
```

规则必须是：`general` 永远不脏；network 比较 trim 前的输入值与基线；mirrors 比较长度、顺序和 `id/name/urlTemplate/enabled`，明确忽略仅供 React identity 使用的 `clientKey`；translation 比较默认服务、每个普通字段、`credential` 和 `clearCredential`。从服务端创建草稿时，已有镜像的 `clientKey` 固定为 `saved:${id}`；请求构建时 trim 文本、剥离 `clientKey` 并把空值转为 `null`；新镜像空 ID 转为 `null`。

- [ ] **Step 4: 添加完整双语消息契约**

在 `MessageDictionary` 及中英文对象加入以下键，值固定如下：

| Key | 中文 | English |
|---|---|---|
| `settingsCategories` | 设置分类 | Settings categories |
| `generalSettings` | 常规 | General |
| `generalSettingsDescription` | 应用语言与基础偏好 | Language and basic preferences |
| `networkSettingsDescription` | 配置 Octopus 的外部连接方式 | Configure how Octopus connects externally |
| `downloadSources` | 下载源 | Download sources |
| `downloadSourcesDescription` | 按顺序管理下载镜像 | Manage download mirrors in order |
| `translationSettingsDescription` | 选择默认服务，并分别维护各服务凭据 | Choose a default service and manage each provider |
| `translationProviders` | 翻译服务商 | Translation providers |
| `defaultTranslationProvider` | 默认翻译服务 | Default translation provider |
| `saveNetworkSettings` | 保存网络设置 | Save network settings |
| `saveDownloadSources` | 保存下载源设置 | Save download sources |
| `saveTranslationSettings` | 保存翻译设置 | Save translation settings |
| `saveAndSwitch` | 保存并切换 | Save and switch |
| `discardChanges` | 放弃修改 | Discard changes |
| `unsavedCategoryTitle(name)` | 保存{name}设置？ | Save {name} settings? |
| `unsavedCategoryDescription(current, target)` | {current}存在未保存的修改。切换到{target}前，请保存或放弃这些修改。 | {current} has unsaved changes. Save or discard them before switching to {target}. |
| `editMirror(index, name)` | 编辑镜像 {index}：{name} | Edit mirror {index}: {name} |
| `unsavedCategoryStatus(name)` | {name}有未保存的修改 | {name} has unsaved changes |

更新 `messages.test.ts` 的结构一致性测试和固定文案断言。

- [ ] **Step 5: 运行纯函数和国际化测试**

Run: `npm test -- src/features/settings/settingsDraft.test.ts src/i18n/messages.test.ts`

Expected: 两个测试文件全部 PASS。

- [ ] **Step 6: 提交草稿内核和文案**

```bash
git add src/features/settings/settingsDraft.ts src/features/settings/settingsDraft.test.ts src/i18n/messages.ts src/i18n/messages.test.ts
git commit -m "功能：建立设置分类草稿状态"
```

---

### Task 4: 分类壳层、切换保护与保存编排

**Files:**
- Create: `src/features/settings/SettingsCategoryNav.tsx`
- Create: `src/features/settings/UnsavedSettingsDialog.tsx`
- Create: `src/features/settings/GeneralSettingsPanel.tsx`
- Create: `src/features/settings/NetworkSettingsPanel.tsx`
- Create: `src/features/settings/MirrorSettingsPanel.tsx`
- Create: `src/features/settings/TranslationSettingsPanel.tsx`
- Modify: `src/features/settings/SettingsPage.tsx:1-371`
- Modify: `src/features/settings/SettingsPage.test.tsx:12-348`
- Modify: `src/styles.css:935-1200,1239-1262`
- Modify: `src-tauri/src/settings/mod.rs`
- Modify: `src-tauri/src/lib.rs`
- Modify: `src/models/settings.ts`
- Modify: `src/features/settings/settingsDraft.ts`
- Modify: `src/features/settings/settingsDraft.test.ts`
- Modify: `src/lib/commands.ts`

**Interfaces:**
- Consumes: Task 2 的三个分类保存命令；Task 3 的分类、草稿和请求构建函数。
- Produces: 可访问分类导航、四个完整可用的分类面板、三个独立保存入口和未保存切换对话框。
- Produces: 按 `network | mirrors | translation` 分别保存的 `status/errorMessage`；一个分类的成功或错误状态不得显示到另一个分类。

- [ ] **Step 1: 更新命令 mock，并写分类与切换保护失败测试**

将测试 mock 改为：

```typescript
vi.mock('../../lib/commands', () => ({
  getSettings: vi.fn(),
  saveNetworkSettings: vi.fn(),
  saveMirrorSettings: vi.fn(),
  saveTranslationSettings: vi.fn(),
}));
```

删除测试中的重复 `SettingsDto`，直接导入 `Settings`；删除 `readFileSync`、`stylesCss`、`declarationFor` 和“uses approved 44px BEM targets”源码文本断言。交互测试只验证可观察行为，不通过 grep CSS 证明尺寸。

增加测试：

```typescript
it('shows four settings categories without a duplicate settings header', async () => {
  getSettings.mockResolvedValue(loadedSettings);
  renderSettings();
  const nav = await screen.findByRole('navigation', { name: /settings categories/i });
  expect(within(nav).getAllByRole('button').map((button) => button.textContent)).toEqual([
    'General', 'Network', 'Download sources', 'Translation',
  ]);
  expect(screen.queryByText('Octopus')).not.toBeInTheDocument();
});

it('keeps language immediate and never calls a settings save command', async () => {
  getSettings.mockResolvedValue(loadedSettings);
  renderSettings();
  await userEvent.click(await screen.findByRole('radio', { name: '中文' }));
  expect(localStorage.getItem('octopus.locale')).toBe('zh-CN');
  expect(saveNetworkSettings).not.toHaveBeenCalled();
  expect(saveMirrorSettings).not.toHaveBeenCalled();
  expect(saveTranslationSettings).not.toHaveBeenCalled();
});

it('requires save discard or cancel before leaving a dirty category', async () => {
  getSettings.mockResolvedValue(loadedSettings);
  renderSettings();
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Network' }));
  const proxy = screen.getByRole('textbox', { name: /proxy url/i });
  await user.clear(proxy);
  await user.type(proxy, 'https://edited.example');
  const mirrors = screen.getByRole('button', { name: 'Download sources' });
  await user.click(mirrors);

  const dialog = screen.getByRole('dialog', { name: /save network settings/i });
  expect(within(dialog).getByRole('button', { name: /save and switch/i })).toHaveFocus();
  await user.click(within(dialog).getByRole('button', { name: /cancel/i }));
  expect(screen.getByRole('heading', { name: 'Network' })).toBeInTheDocument();
  expect(mirrors).toHaveFocus();
});
```

再分别测试：放弃恢复 canonical 网络值后切换；保存成功后切换；保存失败后停留、保留草稿并显示 alert；保存中分类按钮和保存按钮禁用；切换分类不会继承其他分类的 saved/error 状态。保留并迁移现有“保存请求 pending 时继续编辑”回归测试：旧请求成功后不得覆盖新输入，新输入相对新 canonical baseline 继续为 dirty。

- [ ] **Step 2: 运行设置页测试并确认红灯**

Run: `npm test -- src/features/settings/SettingsPage.test.tsx`

Expected: FAIL，缺少分类导航、分类命令和未保存对话框。

- [ ] **Step 3: 实现分类导航与未保存对话框**

`SettingsCategoryNav` 接口固定为：

```typescript
type Props = {
  active: SettingsCategory;
  disabled: boolean;
  errors: Partial<Record<PersistedSettingsCategory, string | null>>;
  onSelect(category: SettingsCategory, trigger: HTMLButtonElement): void;
};
```

渲染 `<nav aria-label={t.settingsCategories}>` 和四个至少 44px 的按钮；当前项使用 `aria-current="page"`。遍历 `errors`，每个有错误的分类同时显示错误图标和屏幕可读文本，不把单一 `errorCategory` 当作全局状态。

`UnsavedSettingsDialog` 使用 Ant Design `Modal`，接口为：

```typescript
type Props = {
  current: SettingsCategory;
  target: SettingsCategory;
  saving: boolean;
  onSaveAndSwitch(): void;
  onDiscard(): void;
  onCancel(): void;
};
```

打开时将焦点放到“保存并切换”；Escape 触发取消；保存中禁止关闭和重复操作。

- [ ] **Step 4: 重写 SettingsPage 编排并接入四个完整分类面板**

`SettingsPage` 持有：

```typescript
const [activeCategory, setActiveCategory] = useState<SettingsCategory>('general');
const [draft, setDraft] = useState<SettingsDraft | null>(null);
const [baseline, setBaseline] = useState<SettingsDraft | null>(null);
const [pendingCategory, setPendingCategory] = useState<SettingsCategory | null>(null);
const pendingTrigger = useRef<HTMLButtonElement | null>(null);
const [saveStates, setSaveStates] = useState<Record<PersistedSettingsCategory, CategorySaveState>>(initialSaveStates);
const editRevisions = useRef<Record<PersistedSettingsCategory, number>>({ network: 0, mirrors: 0, translation: 0 });
```

加载成功时同时创建 draft 与 baseline。干净分类立即切换；脏分类记录 target 和 trigger 后打开对话框。放弃时只调用 `resetCategoryDraft(activeCategory, draft, baseline)`。每次分类字段变更都递增对应 revision；发起保存时捕获 `submittedRevision` 和该分类的 submitted snapshot。

在 `settingsDraft.ts` 增加并单测 `reconcileCategorySaveSuccess(category, currentDraft, submittedDraft, canonicalSettings)`：baseline 总是更新为完整 canonical draft；未保存的其他分类从 canonical 刷新；目标分类仅当当前字段仍等于 submitted snapshot 时采用 canonical 值，否则保留用户在 pending 期间的新输入，使其相对新 baseline 继续 dirty。只有 revision 仍等于 `submittedRevision` 时，“保存并切换”才进入目标分类；若出现更新编辑则关闭对话框、停留原分类并显示未保存状态。命令失败关闭切换对话框、停留当前分类、保留草稿并只更新该分类的 error。

`CategorySaveState` 为 `{ status: 'idle' | 'saving' | 'saved' | 'error'; errorMessage: string | null }`，三个持久化分类各有独立实例；面板只接收自己的状态。`NetworkSettingsPanel` 仅接收 `value/error/onChange/onSave/dirty/saving/status`，客户端用现有 `isValidProxyUrl` 规则；按钮调用 `saveNetworkSettings(buildNetworkRequest(draft))`。`MirrorSettingsPanel` 和 `TranslationSettingsPanel` 在本任务先完整迁移现有字段、校验、镜像增删排序、凭据替换/清除与分类保存行为，确保没有占位面板；Task 5/6 再分别加入已批准的紧凑 disclosure 和 provider tabs 交互。任一分类保存成功都更新 `['settings']` cache；网络或翻译保存成功继续 invalidate `['releases']`，镜像保存不做无关 invalidation。

四个面板和测试全部迁移到分类命令后，在同一步删除 Rust `SaveSettingsRequest`/`save_settings`、Tauri `save_settings` 注册、TypeScript `SaveSettingsRequest`/`saveSettings`。先迁移最后调用方再删除定义；不得留下别名、shim 或废弃导出。

- [ ] **Step 5: 添加壳层与网络基础样式**

在 `src/styles.css` 把旧 `.settings-page > h1` 和纵向卡片布局替换为三列桌面布局：全局活动栏由 App 保持，设置页内部使用 `214px minmax(0, 1fr)`；分类栏顶部只有 8px padding，无标题块。定义 `.settings-category-nav`、`.settings-category-nav__item`、`.settings-detail`、`.settings-detail__header`、`.settings-panel`、`.settings-panel__actions`、`.settings-unsaved-status`，并为 `:focus-visible`、`aria-current`、disabled 和 error 状态提供非颜色单一提示。

- [ ] **Step 6: 运行壳层与完整切换目标测试**

Run: `npm test -- src/features/settings/SettingsPage.test.tsx src/features/settings/settingsDraft.test.ts`

Expected: 两个测试文件全部 PASS；pending 保存响应不会覆盖新编辑，且没有因后续视觉细化而保留的失败或跳过测试。

Run: `npm run build`

Expected: PASS，且 TypeScript 不再引用旧整体保存类型或命令。

Run: `cargo test --manifest-path src-tauri/Cargo.toml --test settings_persistence -- --nocapture`

Expected: PASS，且 Rust/Tauri 不再引用旧整体保存请求或命令。

- [ ] **Step 7: 提交分类壳层**

```bash
git add src-tauri/src/settings/mod.rs src-tauri/src/lib.rs src/models/settings.ts src/lib/commands.ts src/features/settings/settingsDraft.ts src/features/settings/settingsDraft.test.ts src/features/settings/SettingsCategoryNav.tsx src/features/settings/UnsavedSettingsDialog.tsx src/features/settings/GeneralSettingsPanel.tsx src/features/settings/NetworkSettingsPanel.tsx src/features/settings/MirrorSettingsPanel.tsx src/features/settings/TranslationSettingsPanel.tsx src/features/settings/SettingsPage.tsx src/features/settings/SettingsPage.test.tsx src/styles.css
git commit -m "功能：实现设置分类导航与独立保存"
```

---

### Task 5: 下载源紧凑列表与独立保存

**Files:**
- Modify: `src/features/settings/MirrorSettingsPanel.tsx`
- Modify: `src/features/settings/SettingsPage.tsx`
- Modify: `src/features/settings/SettingsPage.test.tsx`
- Modify: `src/styles.css`

**Interfaces:**
- Consumes: `saveMirrorSettings(buildMirrorRequest(draft))`。
- Produces: 展开状态 `expandedMirrorKey: string | null`，新镜像用稳定的前端临时 key，不把数组下标当持久标识。
- Produces: opener 名称 `Edit mirror {index}: {name}`、`aria-expanded`、`aria-controls`。

- [ ] **Step 1: 写镜像展开、焦点和独立请求失败测试**

```typescript
it('adds expands and focuses a new mirror before saving only mirrors', async () => {
  getSettings.mockResolvedValue({ ...loadedSettings, mirrors: [] });
  saveMirrorSettings.mockImplementation(async ({ mirrors }) => ({
    ...loadedSettings,
    mirrors: mirrors.map((mirror, index) => ({ ...mirror, id: mirror.id ?? `new-${index}`, sortOrder: index })),
  }));
  renderSettings();
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Download sources' }));
  await user.click(screen.getByRole('button', { name: /add mirror/i }));
  const name = screen.getByRole('textbox', { name: /mirror 1 name/i });
  expect(name).toHaveFocus();
  await user.type(name, 'Primary');
  await user.type(screen.getByRole('textbox', { name: /mirror 1 url template/i }), 'https://mirror.example/{url}');
  await user.click(screen.getByRole('button', { name: /save download sources/i }));
  await waitFor(() => expect(saveMirrorSettings).toHaveBeenCalledWith({
    mirrors: [{ id: null, name: 'Primary', urlTemplate: 'https://mirror.example/{url}', enabled: true }],
  }));
  expect(saveNetworkSettings).not.toHaveBeenCalled();
  expect(saveTranslationSettings).not.toHaveBeenCalled();
});

it('exposes expansion and preserves mirror order after move and delete', async () => {
  getSettings.mockResolvedValue(loadedSettings);
  renderSettings();
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Download sources' }));
  const opener = screen.getByRole('button', { name: /edit mirror 1: primary/i });
  expect(opener).toHaveAttribute('aria-expanded', 'false');
  await user.click(opener);
  expect(opener).toHaveAttribute('aria-expanded', 'true');
  await user.click(screen.getByRole('button', { name: /move mirror 2 up/i }));
  await user.click(screen.getByRole('button', { name: /remove mirror 2/i }));
  await user.click(screen.getByRole('button', { name: /save download sources/i }));
  expect(saveMirrorSettings.mock.calls[0][0].mirrors.map((mirror) => mirror.id)).toEqual(['mirror-2']);
});
```

- [ ] **Step 2: 运行设置页镜像测试并确认红灯**

Run: `npm test -- src/features/settings/SettingsPage.test.tsx -t "mirror|download sources"`

Expected: FAIL 只指向新增 disclosure、`aria-expanded/aria-controls`、新增镜像自动展开聚焦和紧凑摘要交互；Task 4 已有的镜像字段与独立保存行为继续 PASS。

- [ ] **Step 3: 改造 MirrorSettingsPanel 为紧凑 disclosure 列表**

面板 props 必须只处理镜像分类：

```typescript
type Props = {
  mirrors: MirrorDraft[];
  dirty: boolean;
  saving: boolean;
  status: 'idle' | 'saved' | 'error';
  errorMessage: string | null;
  onChange(mirrors: MirrorDraft[]): void;
  onSave(): void;
};
```

列表摘要始终展示名称、URL 和启用状态；一次只展开一个编辑区。新增时用组件内单调递增 ref 生成不会随重排变化的 `clientKey`，其值为 `new:${nextKey++}`，其余字段为 `id: ''`、`name: ''`、`urlTemplate: ''`、`enabled: true` 和当前 `sortOrder`；随后设置 `expandedMirrorKey=clientKey`，并在 layout effect 中聚焦名称输入。React `key`、`aria-controls` 和展开状态只使用 `clientKey`；移动或删除后保留其余条目的 key，并重新计算连续 `sortOrder`。删除、上下移动和展开按钮保留 44px 命中区和可读名称。

- [ ] **Step 4: 添加下载源扁平列表样式并运行测试**

样式使用单层边框列表，不使用独立大卡片；展开区以浅灰背景和左侧缩进表达层级。状态文字同时包含“已启用/已停用”。

Run: `npm test -- src/features/settings/SettingsPage.test.tsx`

Expected: 整个当前 `SettingsPage.test.tsx` PASS；翻译的基础字段、校验与独立保存继续为绿，Task 6 尚未加入的 provider tabs 测试不提前制造失败。

- [ ] **Step 5: 提交下载源面板**

```bash
git add src/features/settings/MirrorSettingsPanel.tsx src/features/settings/SettingsPage.tsx src/features/settings/SettingsPage.test.tsx src/styles.css
git commit -m "功能：实现下载源展开编辑与独立保存"
```

---

### Task 6: 翻译服务商标签页与独立保存

**Files:**
- Modify: `src/features/settings/TranslationSettingsPanel.tsx`
- Modify: `src/features/settings/SettingsPage.tsx`
- Modify: `src/features/settings/SettingsPage.test.tsx`
- Modify: `src/styles.css`

**Interfaces:**
- Consumes: `saveTranslationSettings(buildTranslationRequest(draft))`。
- Produces: `viewedProvider: TranslationProviderId`，独立于 `activeTranslationProvider`。
- Produces: `tablist` 名称 `Translation providers`，`tabpanel` 由选中 provider tab 标记；默认服务使用独立 radio group `Default translation provider`。

- [ ] **Step 1: 写服务商查看与默认服务分离失败测试**

```typescript
it('views provider details without changing the default provider', async () => {
  getSettings.mockResolvedValue(loadedSettings);
  renderSettings();
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Translation' }));
  const tabs = screen.getByRole('tablist', { name: /translation providers/i });
  await user.click(within(tabs).getByRole('tab', { name: /google, credential missing/i }));
  expect(screen.getByRole('tabpanel', { name: /google/i })).toBeInTheDocument();
  expect(screen.getByRole('radio', { name: 'Baidu' })).toBeChecked();
  expect(screen.getByRole('radio', { name: 'Google' })).not.toBeChecked();
});

it('saves only translation fields and preserves configured secrets when blank', async () => {
  getSettings.mockResolvedValue(loadedSettings);
  saveTranslationSettings.mockResolvedValue({ ...loadedSettings, activeTranslationProvider: 'google' });
  renderSettings();
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Translation' }));
  await user.click(screen.getByRole('radio', { name: 'Google' }));
  await user.click(screen.getByRole('button', { name: /save translation settings/i }));

  await waitFor(() => expect(saveTranslationSettings).toHaveBeenCalledOnce());
  const request = saveTranslationSettings.mock.calls[0][0];
  expect(request.activeTranslationProvider).toBe('google');
  expect(request.translationProviders.find((provider) => provider.providerId === 'baidu')).toMatchObject({
    credential: null,
    clearCredential: false,
  });
  expect(saveNetworkSettings).not.toHaveBeenCalled();
  expect(saveMirrorSettings).not.toHaveBeenCalled();
});
```

保留并迁移现有必填字段、凭据替换与清除互斥、显式清除和结构化 Tauri 错误测试。客户端校验失败后必须聚焦第一个无效字段；命令保存失败保留整个翻译草稿。

- [ ] **Step 2: 运行翻译目标测试并确认红灯**

Run: `npm test -- src/features/settings/SettingsPage.test.tsx -t "provider|translation|credential"`

Expected: FAIL 只指向新增 provider `tablist/tabpanel` 以及“查看服务商不改变默认服务”的交互；Task 4 已有的翻译字段、凭据规则和独立保存继续 PASS。

- [ ] **Step 3: 改造 TranslationSettingsPanel 为服务商标签页**

面板只渲染选中服务商的字段，但请求仍包含四个服务商。provider tab accessible name 组合服务商名与凭据状态，例如 `Baidu, credential configured`；tab 仅更新 `viewedProvider`。默认服务 radio group 单独更新 `activeTranslationProvider`。

沿用现有字段矩阵：LibreTranslate=`endpoint, credential`；Baidu=`appId, credential`；Google=`projectId, credential`；Microsoft=`region, credential`。沿用现有 required 矩阵和 credential configured/missing/unavailable 状态。输入新凭据时取消 `clearCredential`；勾选清除时清空临时 credential。

- [ ] **Step 4: 完成翻译样式与整页测试**

provider strip 使用四等分扁平标签，不混用卡片视觉；选中态同时使用背景、字重和 `aria-selected`。凭据危险操作与普通字段保持空间分隔。

Run: `npm test -- src/features/settings/SettingsPage.test.tsx src/features/settings/settingsDraft.test.ts src/i18n/messages.test.ts`

Expected: 全部 PASS，无跳过测试。

- [ ] **Step 5: 提交翻译面板**

```bash
git add src/features/settings/TranslationSettingsPanel.tsx src/features/settings/SettingsPage.tsx src/features/settings/SettingsPage.test.tsx src/styles.css
git commit -m "功能：实现翻译服务分类编辑与保存"
```

---

### Task 7: 响应式、无障碍与端到端验证

**Files:**
- Modify: `src/features/settings/SettingsPage.test.tsx`
- Modify: `src/features/settings/SettingsPage.tsx`
- Modify: `src/features/settings/SettingsCategoryNav.tsx`
- Modify: `src/features/settings/UnsavedSettingsDialog.tsx`
- Modify: `src/features/settings/MirrorSettingsPanel.tsx`
- Modify: `src/features/settings/TranslationSettingsPanel.tsx`
- Modify: `src/styles.css`

**Interfaces:**
- Consumes: Tasks 1-6 完整实现。
- Produces: A 方案最终视觉、键盘焦点合同和完整验证证据。

- [ ] **Step 1: 补齐焦点与状态行为失败测试**

增加：普通干净分类切换后焦点保留在分类按钮；Escape/取消后焦点返回尝试切换的分类按钮；放弃或保存成功后目标分类按钮被选中并获得焦点；客户端校验聚焦首个字段；保存失败 alert 使用可读错误但不泄漏未知 Error 细节；展开按钮有 `aria-controls`。不得读取 `src/styles.css` 或断言 CSS 源码字符串；44px 命中区、响应式布局和遮挡问题在 Step 4 的真实渲染检查中验证。

- [ ] **Step 2: 实现焦点与状态修订并运行完整目标测试**

在 `SettingsPage` 集中维护切换触发按钮 ref：干净切换不主动搬移焦点；取消/Escape 关闭后显式恢复到尝试切换的按钮；放弃或保存成功后切换分类并在渲染完成后聚焦目标按钮。对话框关闭时关闭 Ant Design 的重复自动回焦，避免与编排层竞争。各面板提交校验时按 DOM 顺序聚焦第一个无效字段；异步命令错误只更新 `role="alert"` 和分类错误状态，不抢焦点。

Run: `npm test -- src/features/settings/SettingsPage.test.tsx src/features/settings/settingsDraft.test.ts src/i18n/messages.test.ts`

Expected: PASS。

Run: `cargo test --manifest-path src-tauri/Cargo.toml --test settings_persistence -- --nocapture`

Expected: PASS。

- [ ] **Step 3: 完成小窗口和 reduced-motion 样式**

在现有 `@media (max-width: 1020px)` 中把分类栏缩为 176px、内容 padding 缩为 18px、字段双列退化为单列，但分类栏保持可见。固定分类内容区与操作栏的滚动关系，确保最后一个字段不被保存栏遮挡。在 `prefers-reduced-motion: reduce` 中关闭展开和对话框自定义过渡，不覆盖 Ant Design 的可访问焦点行为。

- [ ] **Step 4: 构建并运行原生窗口行为检查**

Run: `npm run build`

Expected: TypeScript 与 Vite 构建成功，无旧 `saveSettings`/`SaveSettingsRequest` 引用。

Run: `npm run tauri dev`

在原生窗口逐项验证：

1. 进入设置后分类栏顶部直接显示“常规”，没有重复标题。
2. 语言切换即时生效且不出现保存按钮。
3. 网络、下载源和翻译只调用各自保存路径并显示各自状态。
4. 三种未保存切换操作与键盘焦点符合规格。
5. 镜像新增自动展开并聚焦；移动、删除、启用状态正确。
6. 查看翻译服务商不会改变默认服务；显式保存后 Release 翻译状态刷新。
7. 缩小窗口后分类栏仍可用，没有水平溢出或被保存栏遮挡的字段；在小窗口和默认窗口中检查分类按钮、保存按钮、镜像操作按钮的实际命中框宽高均不小于 44px。

- [ ] **Step 5: 提交最终无障碍与响应式修订**

```bash
git add src/features/settings/SettingsPage.tsx src/features/settings/SettingsPage.test.tsx src/features/settings/SettingsCategoryNav.tsx src/features/settings/UnsavedSettingsDialog.tsx src/features/settings/MirrorSettingsPanel.tsx src/features/settings/TranslationSettingsPanel.tsx src/styles.css
git commit -m "完善：补齐设置界面无障碍与响应式行为"
```
