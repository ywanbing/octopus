# AI 翻译与翻译设置页重设计实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 增加可保存多个配置的 OpenAI 兼容 AI 翻译，并把翻译设置改为最大宽度 920px 的主从式配置中心。

**Architecture:** 后端用稳定 UUID 持久化 AI 配置与 Header 元数据，用通用 `CredentialKey` 把 API Key 和 Header 值保存在系统凭据库；运行时注册表根据 `translationMode` 构建传统翻译器或 OpenAI 兼容翻译器。前端把翻译设置收敛为独立 `TranslationSettingsDraft`，页面通过“翻译方式 + 配置列表 + 详情编辑器”管理草稿，继续复用现有分类级保存、并发编辑协调和离开确认。

**Tech Stack:** Rust 2021、Tauri 2、sqlx/SQLite、reqwest、keyring、React 18、TypeScript、Vitest、Testing Library、原生 CSS。

## Global Constraints

- 翻译目标语言继续固定为简体中文。
- OpenAI 兼容请求固定使用 `{baseUrl}/chat/completions`、`stream: false`。
- AI 配置必须支持多个稳定 UUID；API Key 可为空。
- 自定义 Header 名称大小写不敏感唯一；禁止 `Host`、`Content-Length`、`Content-Type`。
- 自定义 `Authorization` 覆盖 API Key 生成的 Bearer Authorization。
- API Key 和所有自定义 Header 值不得写入 SQLite 或通过设置查询返回明文。
- 当前使用配置与正在查看配置必须独立；测试连接不保存设置。
- 当前使用的 AI 配置不能直接删除；切到传统接口后删除时清空 `activeAiProfileId`。
- 翻译设置最大宽度 920px 并居中；其他设置分类继续使用 760px。
- 720–919px 使用 190px 列表；小于 720px 使用列表到详情的单面板导航。
- 保留现有四个传统翻译服务、分类级保存、保存回滚和未保存离开确认。
- Git 提交信息必须使用中文。

---

### Task 1: 数据库与后端设置数据模型

**Files:**
- Create: `src-tauri/migrations/0003_ai_translation.sql`
- Create: `src-tauri/src/settings/translation.rs`
- Modify: `src-tauri/src/settings/mod.rs:12-87`
- Modify: `src-tauri/src/db/repository.rs:566-631`
- Modify: `src-tauri/tests/repository_persistence.rs`
- Modify: `src-tauri/tests/settings_persistence.rs:871-931`

**Interfaces:**
- Produces: `TranslationMode`, `AiProfileRecord`, `AiHeaderRecord`, `AiProfileInput`, `AiHeaderInput`, `AiProfileView`, `AiHeaderView`.
- Produces: `SettingsRecord.translation_mode`, `SettingsRecord.active_ai_profile_id`, `SettingsRecord.ai_profiles`.
- Consumes later: credential、运行时、命令和前端任务都以这些字段名为唯一契约。

- [ ] **Step 1: 写入失败的数据库往返测试**

在 `src-tauri/tests/repository_persistence.rs` 增加：

```rust
#[tokio::test]
async fn settings_round_trip_preserves_ai_profiles_and_headers() {
    let repo = Repository::new_in_memory().await.unwrap();
    let mut settings = repo.get_settings().await.unwrap();
    settings.translation_mode = TranslationMode::Ai;
    settings.active_ai_profile_id = Some("ai-1".into());
    settings.ai_profiles = vec![AiProfileRecord {
        id: "ai-1".into(),
        name: "DeepSeek 翻译".into(),
        base_url: "https://api.deepseek.com/v1".into(),
        model: "deepseek-chat".into(),
        headers: vec![AiHeaderRecord {
            id: "header-1".into(),
            name: "X-Workspace".into(),
        }],
    }];

    repo.persist_settings(&settings).await.unwrap();
    let loaded = repo.get_settings().await.unwrap();

    assert_eq!(loaded.translation_mode, TranslationMode::Ai);
    assert_eq!(loaded.active_ai_profile_id.as_deref(), Some("ai-1"));
    assert_eq!(loaded.ai_profiles, settings.ai_profiles);
}
```

同步更新 `settings_persistence.rs::record`，让旧测试显式使用 `TranslationMode::Provider`、`active_ai_profile_id: None`、`ai_profiles: vec![]`。

- [ ] **Step 2: 运行测试并确认失败**

Run: `cargo test --test repository_persistence settings_round_trip_preserves_ai_profiles_and_headers -- --exact`

Expected: FAIL，提示 `TranslationMode` / `AiProfileRecord` 不存在或数据库缺少 AI 字段。

- [ ] **Step 3: 增加迁移和完整数据类型**

`src-tauri/migrations/0003_ai_translation.sql`：

```sql
ALTER TABLE app_settings
ADD COLUMN translation_mode TEXT NOT NULL DEFAULT 'provider'
CHECK(translation_mode IN ('provider', 'ai'));

ALTER TABLE app_settings
ADD COLUMN active_ai_profile_id TEXT;

CREATE TABLE ai_translation_profiles (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    base_url TEXT NOT NULL,
    model TEXT NOT NULL,
    sort_order INTEGER NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE ai_translation_headers (
    id TEXT PRIMARY KEY,
    profile_id TEXT NOT NULL REFERENCES ai_translation_profiles(id) ON DELETE CASCADE,
    name TEXT NOT NULL COLLATE NOCASE,
    sort_order INTEGER NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(profile_id, name)
);
```

`src-tauri/src/settings/translation.rs` 定义并由 `settings/mod.rs` 公开重导出：

```rust
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TranslationMode { Provider, Ai }

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AiHeaderRecord { pub id: String, pub name: String }

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AiProfileRecord {
    pub id: String,
    pub name: String,
    pub base_url: String,
    pub model: String,
    pub headers: Vec<AiHeaderRecord>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiHeaderInput {
    pub id: String,
    pub name: String,
    pub value: Option<String>,
    pub clear_value: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiProfileInput {
    pub id: String,
    pub name: String,
    pub base_url: String,
    pub model: String,
    pub api_key: Option<String>,
    pub clear_api_key: bool,
    pub headers: Vec<AiHeaderInput>,
}
```

把 `SettingsRecord` 和 `SettingsView` 扩为：

```rust
pub struct SettingsRecord {
    pub proxy_url: Option<String>,
    pub mirrors: Vec<MirrorSetting>,
    pub translation_mode: TranslationMode,
    pub active_ai_profile_id: Option<String>,
    pub ai_profiles: Vec<AiProfileRecord>,
    pub active_translation_provider: TranslationProviderId,
    pub translation_providers: Vec<TranslationProviderRecord>,
}
```

`Repository::get_settings` 按 `sort_order,id` 加载 profile 和 header；`persist_settings` 在同一事务内先把 `active_ai_profile_id` 置空，再删除并重建 AI 表，最后更新 `app_settings.translation_mode` 和最终 active ID，避免活动 ID 指向已删除行。

- [ ] **Step 4: 运行数据库与设置回归测试**

Run: `cargo test --test repository_persistence settings_round_trip_preserves_ai_profiles_and_headers -- --exact`

Expected: PASS。

Run: `cargo test --test settings_persistence settings_survive_closing_and_reopening_a_file_database_with_mirror_order_intact -- --exact`

Expected: PASS，旧数据库默认 `translationMode=provider` 且传统配置不变。

- [ ] **Step 5: 提交**

```bash
git add src-tauri/migrations/0003_ai_translation.sql src-tauri/src/settings/translation.rs src-tauri/src/settings/mod.rs src-tauri/src/db/repository.rs src-tauri/tests/repository_persistence.rs src-tauri/tests/settings_persistence.rs
git commit -m "功能：增加 AI 翻译配置存储模型"
```

---

### Task 2: 通用凭据键与系统凭据存储

**Files:**
- Modify: `src-tauri/src/settings/credentials.rs`
- Modify: `src-tauri/src/settings/mod.rs:107-233`
- Modify: `src-tauri/src/runtime.rs:1-35`
- Modify: `src-tauri/src/translation/registry.rs:1-100`
- Modify: `src-tauri/src/lib.rs:103-117`
- Modify: `src-tauri/tests/settings_persistence.rs`

**Interfaces:**
- Produces: `CredentialKey::{Provider, AiApiKey, AiHeaderValue}` 和 `CredentialKey::account()`。
- Produces: `CredentialStore::{get,set,delete}(&CredentialKey, ...)`。
- Produces: `credential_keys(&SettingsRecord) -> Vec<CredentialKey>`。
- Consumes: Task 1 的稳定 profile/header ID。

- [ ] **Step 1: 写入失败的凭据账户测试**

在 `settings/credentials.rs` 的测试模块增加：

```rust
#[test]
fn credential_accounts_keep_legacy_provider_keys_and_scope_ai_secrets() {
    assert_eq!(
        CredentialKey::Provider(TranslationProviderId::Google).account(),
        "google"
    );
    assert_eq!(
        CredentialKey::AiApiKey("profile-a".into()).account(),
        "ai:profile-a:api-key"
    );
    assert_eq!(
        CredentialKey::AiHeaderValue {
            profile_id: "profile-a".into(),
            header_id: "header-b".into(),
        }.account(),
        "ai:profile-a:header:header-b"
    );
}
```

- [ ] **Step 2: 运行测试并确认失败**

Run: `cargo test settings::credentials::tests::credential_accounts_keep_legacy_provider_keys_and_scope_ai_secrets --lib -- --exact`

Expected: FAIL，提示 `CredentialKey` 不存在。

- [ ] **Step 3: 实现通用凭据键并迁移调用方**

核心接口：

```rust
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum CredentialKey {
    Provider(TranslationProviderId),
    AiApiKey(String),
    AiHeaderValue { profile_id: String, header_id: String },
}

impl CredentialKey {
    pub fn account(&self) -> String {
        match self {
            Self::Provider(id) => id.as_str().to_owned(),
            Self::AiApiKey(profile_id) => format!("ai:{profile_id}:api-key"),
            Self::AiHeaderValue { profile_id, header_id } =>
                format!("ai:{profile_id}:header:{header_id}"),
        }
    }
}

#[async_trait]
pub trait CredentialStore: Send + Sync {
    async fn get(&self, key: &CredentialKey) -> Result<Option<String>, CredentialError>;
    async fn set(&self, key: &CredentialKey, value: &str) -> Result<(), CredentialError>;
    async fn delete(&self, key: &CredentialKey) -> Result<(), CredentialError>;
}
```

`KeyringCredentialStore` 只把 `key.account()` 交给 keyring。传统 provider 账户名保持 `google` 等旧值，现有凭据无需迁移。

增加：

```rust
pub fn credential_keys(settings: &SettingsRecord) -> Vec<CredentialKey> {
    let mut keys = TranslationProviderId::ALL
        .into_iter()
        .map(CredentialKey::Provider)
        .collect::<Vec<_>>();
    for profile in &settings.ai_profiles {
        keys.push(CredentialKey::AiApiKey(profile.id.clone()));
        keys.extend(profile.headers.iter().map(|header| CredentialKey::AiHeaderValue {
            profile_id: profile.id.clone(),
            header_id: header.id.clone(),
        }));
    }
    keys
}
```

把 runtime、registry、启动加载和测试替身统一改成 `HashMap<CredentialKey, String>`；传统注册表通过 `CredentialKey::Provider(active_id)` 读取旧服务凭据。

- [ ] **Step 4: 运行凭据和传统翻译回归测试**

Run: `cargo test settings::credentials::tests::credential_accounts_keep_legacy_provider_keys_and_scope_ai_secrets --lib -- --exact`

Expected: PASS。

Run: `cargo test --test settings_persistence credentials_are_returned_only_as_status_and_never_written_to_sqlite -- --exact`

Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add src-tauri/src/settings/credentials.rs src-tauri/src/settings/mod.rs src-tauri/src/runtime.rs src-tauri/src/translation/registry.rs src-tauri/src/lib.rs src-tauri/tests/settings_persistence.rs
git commit -m "重构：支持按配置存储翻译凭据"
```

---

### Task 3: OpenAI 兼容翻译提供商与运行时选择

**Files:**
- Create: `src-tauri/src/translation/openai.rs`
- Modify: `src-tauri/src/translation/mod.rs:1-8`
- Modify: `src-tauri/src/translation/provider.rs:1-64`
- Modify: `src-tauri/src/translation/registry.rs:49-100`
- Modify: `src-tauri/src/runtime.rs:16-35`
- Modify: `src-tauri/tests/translation_providers.rs`
- Modify: `src-tauri/tests/network_routing.rs`
- Modify: `src-tauri/tests/translation_blocked.rs`

**Interfaces:**
- Produces: `OpenAiTranslationProvider::new(client, base_url, model, api_key, headers)`。
- Produces: `TranslationRegistry.active_provider_id() -> &str`，传统返回原 provider ID，AI 返回 profile UUID。
- Consumes: Task 1 设置模型和 Task 2 凭据 map。

- [ ] **Step 1: 写入失败的 OpenAI 请求契约测试**

在 `translation_providers.rs` 增加：

```rust
#[tokio::test]
async fn openai_sends_chat_completion_with_bearer_and_custom_headers() {
    let server = MockServer::start_async().await;
    let request = server.mock_async(|when, then| {
        when.method(POST)
            .path("/v1/chat/completions")
            .header("authorization", "Bearer secret")
            .header("x-workspace", "octopus")
            .json_body(json!({
                "model": "gpt-4.1-mini",
                "stream": false,
                "messages": [
                    { "role": "system", "content": OPENAI_TRANSLATION_SYSTEM_PROMPT },
                    { "role": "user", "content": "Release body with café and 東京" }
                ]
            }));
        then.status(200).json_body(json!({
            "choices": [{ "message": { "content": "包含咖啡和东京的版本正文" } }]
        }));
    }).await;
    let provider = OpenAiTranslationProvider::new(
        reqwest::Client::new(), server.base_url() + "/v1", "gpt-4.1-mini".into(),
        Some("secret".into()), vec![("X-Workspace".into(), "octopus".into())],
    ).unwrap();

    let result = provider.translate(REQUEST).await.unwrap();

    assert_eq!(result.translated_body, "包含咖啡和东京的版本正文");
    request.assert_hits_async(1).await;
}
```

再增加：自定义 Authorization 覆盖 Bearer、401 映射 Authentication、404 映射 NotFound、429 映射 RateLimited、请求超时映射 Timeout、空 choices/content 映射 Provider。

- [ ] **Step 2: 运行测试并确认失败**

Run: `cargo test --test translation_providers openai_`

Expected: FAIL，提示 `OpenAiTranslationProvider` 不存在。

- [ ] **Step 3: 实现提供商和动态活动 ID**

`openai.rs` 使用以下请求/响应结构：

```rust
pub const OPENAI_TRANSLATION_SYSTEM_PROMPT: &str =
    "Translate the user content into Simplified Chinese. Return only the translation. Preserve Markdown, code blocks, links, version numbers, and proper-noun structure.";

#[derive(Serialize)]
struct ChatRequest<'a> {
    model: &'a str,
    stream: bool,
    messages: [ChatMessage<'a>; 2],
}

#[derive(Serialize)]
struct ChatMessage<'a> { role: &'static str, content: &'a str }

#[derive(Deserialize)]
struct ChatResponse { choices: Vec<ChatChoice> }
#[derive(Deserialize)]
struct ChatChoice { message: ChatResponseMessage }
#[derive(Deserialize)]
struct ChatResponseMessage { content: String }
```

构造请求时先加 Bearer，再按顺序应用自定义 Header，使自定义 Authorization 最后覆盖；URL 使用 `base_url.trim_end_matches('/') + "/chat/completions"`。解析后对 content `trim()`，空文本返回 `TranslationError::Provider`。

扩展 `TranslationError` 增加 `NotFound` 和 `Timeout`；`checked` 在通用 4xx/网络错误前识别 404 和 `reqwest::Error::is_timeout()`。`translate_release` 将 NotFound 归类为 `failed/provider_invalid_request`，将 Timeout 归类为 `retrying/provider_transient`；测试连接命令据此返回独立稳定 code。

`TranslationRegistry` 把 `active_id` 改为 `String`。`TranslationMode::Provider` 沿用现有匹配；`TranslationMode::Ai` 查找 `active_ai_profile_id`，从 `CredentialKey` 取 API Key/Header 值并构建 OpenAI provider。缺失配置时构建 `UnconfiguredTranslationProvider`，但活动 ID 仍为 profile ID 或 `unconfigured`。

- [ ] **Step 4: 运行提供商和翻译缓存回归测试**

Run: `cargo test --test translation_providers`

Expected: PASS。

Run: `cargo test --test translation_blocked`

Expected: PASS，并验证 AI profile UUID 作为 translations.provider_id。

Run: `cargo test --test network_routing`

Expected: PASS，`routing_snapshot` 的活动翻译 ID 断言改为字符串。

- [ ] **Step 5: 提交**

```bash
git add src-tauri/src/translation/openai.rs src-tauri/src/translation/mod.rs src-tauri/src/translation/provider.rs src-tauri/src/translation/registry.rs src-tauri/src/runtime.rs src-tauri/tests/translation_providers.rs src-tauri/tests/network_routing.rs src-tauri/tests/translation_blocked.rs
git commit -m "功能：实现 OpenAI 兼容 AI 翻译"
```

---

### Task 4: AI 设置校验、凭据事务与规范化视图

**Files:**
- Modify: `src-tauri/src/settings/translation.rs`
- Modify: `src-tauri/src/settings/mod.rs:56-315`
- Modify: `src-tauri/tests/settings_persistence.rs`

**Interfaces:**
- Produces: `SaveTranslationSettingsRequest { translation_mode, active_ai_profile_id, ai_profiles, active_translation_provider, translation_providers }`。
- Produces: `SettingsView.ai_profiles`，只返回 `CredentialStatus`。
- Produces: `ValidatedTranslation { translation_mode, active_ai_profile_id, ai_profiles, active_translation_provider, translation_providers, credential_deltas }`，由 `validate_translation(request, existing)` 返回。
- Consumes: Tasks 1–3。

- [ ] **Step 1: 写入失败的 AI 保存与回滚测试**

新增以下行为测试：

```rust
#[tokio::test]
async fn ai_translation_save_round_trips_secret_statuses_without_plaintext() {
    let harness = Harness::new().await;
    let request = ai_translation_request("profile-1", "header-1");

    let view = harness.save_translation(request).await.unwrap();
    let stored = harness.repo.get_settings().await.unwrap();

    assert_eq!(stored.translation_mode, TranslationMode::Ai);
    assert_eq!(stored.active_ai_profile_id.as_deref(), Some("profile-1"));
    assert_eq!(view.ai_profiles[0].api_key_status, CredentialStatus::Configured);
    assert_eq!(view.ai_profiles[0].headers[0].value_status, CredentialStatus::Configured);
    assert_eq!(
        harness.store.value(&CredentialKey::AiApiKey("profile-1".into())).as_deref(),
        Some("ai-secret")
    );
    assert!(!format!("{view:?}").contains("ai-secret"));
}
```

增加：重复名称、非法 URL、非法/重复/受保护 Header、AI 模式无活动配置、清除活动 AI 后切换 provider、删除 profile 清除其全部凭据、数据库失败补偿所有 AI 凭据并保持旧 runtime。

- [ ] **Step 2: 运行测试并确认失败**

Run: `cargo test --test settings_persistence ai_translation_save_round_trips_secret_statuses_without_plaintext -- --exact`

Expected: FAIL，旧请求和视图缺少 AI 字段。

- [ ] **Step 3: 实现完整校验和通用凭据事务**

请求/视图契约：

```rust
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveTranslationSettingsRequest {
    pub translation_mode: TranslationMode,
    pub active_ai_profile_id: Option<String>,
    pub ai_profiles: Vec<AiProfileInput>,
    pub active_translation_provider: TranslationProviderId,
    pub translation_providers: Vec<TranslationProviderInput>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiHeaderView {
    pub id: String,
    pub name: String,
    pub value_status: CredentialStatus,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiProfileView {
    pub id: String,
    pub name: String,
    pub base_url: String,
    pub model: String,
    pub api_key_status: CredentialStatus,
    pub headers: Vec<AiHeaderView>,
}

#[derive(Debug)]
struct ValidatedTranslation {
    translation_mode: TranslationMode,
    active_ai_profile_id: Option<String>,
    ai_profiles: Vec<AiProfileRecord>,
    active_translation_provider: TranslationProviderId,
    translation_providers: Vec<TranslationProviderRecord>,
    credential_deltas: HashMap<CredentialKey, Option<String>>,
}
```

校验必须使用 `Uuid::parse_str` 验证 profile/header ID；名称 trim 后完全文本判重；Base URL 只允许 http/https 且禁止 username/password；Header 用 `HeaderName::from_bytes` / `HeaderValue::from_str` 验证，按 lowercase 判重并拒绝三个保护项。

保存时对“旧记录所有键 ∪ 新记录所有键 ∪ 显式 delta 键”拍快照。候选 runtime 构建成功后再应用凭据；数据库失败时逆序补偿。被删除 profile/header 的旧键自动加入 `None` delta。最终 view 根据候选键快照返回状态，绝不返回值。

- [ ] **Step 4: 运行设置事务测试**

Run: `cargo test --test settings_persistence`

Expected: PASS，包括现有 provider 回滚和新增 AI 回滚。

- [ ] **Step 5: 提交**

```bash
git add src-tauri/src/settings/translation.rs src-tauri/src/settings/mod.rs src-tauri/tests/settings_persistence.rs
git commit -m "功能：保存并校验多个 AI 翻译配置"
```

---

### Task 5: 不持久化的 AI 测试连接命令

**Files:**
- Modify: `src-tauri/src/settings/translation.rs`
- Modify: `src-tauri/src/settings/mod.rs`
- Modify: `src-tauri/src/lib.rs:82-121`
- Modify: `src-tauri/tests/settings_persistence.rs`

**Interfaces:**
- Produces: `TestAiTranslationRequest { profile: AiProfileInput }`。
- Produces: `AiTranslationTestResult { latency_ms: u64 }`。
- Produces: Tauri command `test_ai_translation`。
- Consumes: Task 3 provider和 Task 4 凭据解析规则。

- [ ] **Step 1: 写入失败的未保存值测试**

```rust
#[tokio::test]
async fn test_ai_translation_uses_unsaved_values_without_persisting() {
    let server = MockServer::start_async().await;
    let response = server.mock_async(|when, then| {
        when.method(POST).path("/v1/chat/completions")
            .header("x-draft", "yes");
        then.status(200).json_body(json!({
            "choices": [{ "message": { "content": "你好" } }]
        }));
    }).await;
    let harness = Harness::new().await;
    let before = harness.repo.get_settings().await.unwrap();

    let result = test_ai_translation(
        &harness.repo,
        &harness.runtime,
        &harness.store,
        TestAiTranslationRequest { profile: ai_profile_input(&server.base_url()) },
    ).await.unwrap();

    assert!(result.latency_ms < 30_000);
    assert_eq!(harness.repo.get_settings().await.unwrap(), before);
    response.assert_hits_async(1).await;
}
```

再覆盖：已保存但请求中留空的 API Key/Header 值会从凭据库读取；401/404/429/timeout/invalid response 返回稳定错误 code。

- [ ] **Step 2: 运行测试并确认失败**

Run: `cargo test --test settings_persistence test_ai_translation_uses_unsaved_values_without_persisting -- --exact`

Expected: FAIL，`test_ai_translation` 不存在。

- [ ] **Step 3: 实现测试命令**

```rust
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TestAiTranslationRequest { pub profile: AiProfileInput }

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiTranslationTestResult { pub latency_ms: u64 }
```

`settings::test_ai_translation` 只验证单个输入、从凭据库合并未变更 secret、复用 `runtime.read().await.network().canonical.clone()`，调用 provider 翻译固定文本 `Hello`。用 `Instant` 计算耗时，不调用 `repo.persist_settings`、不替换 runtime。`lib.rs` 注册 `test_ai_translation` 命令并映射现有 `CommandError`。

- [ ] **Step 4: 运行测试连接和 provider 测试**

Run: `cargo test --test settings_persistence test_ai_translation_`

Expected: PASS。

Run: `cargo test --test translation_providers openai_`

Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add src-tauri/src/settings/translation.rs src-tauri/src/settings/mod.rs src-tauri/src/lib.rs src-tauri/tests/settings_persistence.rs
git commit -m "功能：增加 AI 翻译连接测试"
```

---

### Task 6: 前端设置类型、草稿与命令桥接

**Files:**
- Modify: `src/models/settings.ts`
- Modify: `src/features/settings/settingsDraft.ts`
- Modify: `src/features/settings/settingsDraft.test.ts`
- Modify: `src/lib/commands.ts`
- Modify: `src/lib/commands.test.ts`

**Interfaces:**
- Produces: `TranslationSettingsDraft`, `AiProfileDraft`, `AiHeaderDraft`。
- Produces: `buildTranslationRequest`、`createSettingsDraft` 和 `reconcileCategorySaveSuccess` 的 AI 支持。
- Produces: `buildAiTestRequest(draft, profileId): TestAiTranslationRequest` 和 `testAiTranslation(request): Promise<AiTranslationTestResult>`。
- Consumes: Task 4/5 的 camelCase DTO。

- [ ] **Step 1: 写入失败的草稿和命令测试**

在 `settingsDraft.test.ts` 增加：

```typescript
it('builds AI profile and header secret intents without leaking configured values', () => {
  const draft = createSettingsDraft(settingsWithAiProfile);
  draft.translation.aiProfiles[0].apiKey = 'replacement';
  draft.translation.aiProfiles[0].headers[0].value = 'draft-header';

  expect(buildTranslationRequest(draft)).toMatchObject({
    translationMode: 'ai',
    activeAiProfileId: 'profile-1',
    aiProfiles: [{
      id: 'profile-1',
      apiKey: 'replacement',
      clearApiKey: false,
      headers: [{ id: 'header-1', value: 'draft-header', clearValue: false }],
    }],
  });
});

it('reconciles a save response without overwriting edits made while saving', () => {
  const submitted = createSettingsDraft(settingsWithAiProfile);
  const current = structuredClone(submitted);
  current.translation.aiProfiles[0].model = 'newer-model';

  const result = reconcileCategorySaveSuccess('translation', current, submitted, canonicalSettings);

  expect(result.draft.translation.aiProfiles[0].model).toBe('newer-model');
  expect(result.baseline.translation.aiProfiles[0].model).toBe('saved-model');
});
```

在 `commands.test.ts` 断言：

```typescript
await testAiTranslation({ profile });
expect(invokeMock).toHaveBeenCalledWith('test_ai_translation', { request: { profile } });
```

- [ ] **Step 2: 运行测试并确认失败**

Run: `npm test -- src/features/settings/settingsDraft.test.ts src/lib/commands.test.ts`

Expected: FAIL，类型和 `testAiTranslation` 尚不存在。

- [ ] **Step 3: 实现前端契约和嵌套翻译草稿**

核心类型：

```typescript
export type TranslationMode = 'provider' | 'ai';
export type AiHeaderSettings = { id: string; name: string; valueStatus: CredentialStatus };
export type AiProfileSettings = {
  id: string; name: string; baseUrl: string; model: string;
  apiKeyStatus: CredentialStatus; headers: AiHeaderSettings[];
};
export type AiHeaderDraft = AiHeaderSettings & { value: string; clearValue: boolean };
export type AiProfileDraft = Omit<AiProfileSettings, 'headers'> & {
  apiKey: string; clearApiKey: boolean; headers: AiHeaderDraft[];
};
export type TranslationSettingsDraft = {
  mode: TranslationMode;
  activeAiProfileId: string | null;
  aiProfiles: AiProfileDraft[];
  activeProviderId: TranslationProviderId;
  providers: ProviderDraft[];
};
```

`SettingsDraft` 改为 `{ proxyUrl, mirrors, translation }`。比较、重置、请求构建和并发保存回包协调都按稳定 profile/header ID 工作；新草稿用 `crypto.randomUUID()`。

命令桥接：

```typescript
export function testAiTranslation(
  request: TestAiTranslationRequest,
): Promise<AiTranslationTestResult> {
  return invoke('test_ai_translation', { request });
}

export function buildAiTestRequest(
  draft: SettingsDraft,
  profileId: string,
): TestAiTranslationRequest {
  const profile = buildTranslationRequest(draft).aiProfiles.find((item) => item.id === profileId);
  if (!profile) throw new Error(`Unknown AI translation profile: ${profileId}`);
  return { profile };
}
```

- [ ] **Step 4: 运行前端数据层测试**

Run: `npm test -- src/features/settings/settingsDraft.test.ts src/lib/commands.test.ts`

Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add src/models/settings.ts src/features/settings/settingsDraft.ts src/features/settings/settingsDraft.test.ts src/lib/commands.ts src/lib/commands.test.ts
git commit -m "功能：扩展 AI 翻译前端设置模型"
```

---

### Task 7: 主从式翻译设置组件

**Files:**
- Create: `src/features/settings/AiTranslationProfileEditor.tsx`
- Create: `src/features/settings/TranslationProviderEditor.tsx`
- Create: `src/features/settings/translationValidation.ts`
- Create: `src/features/settings/TranslationSettingsPanel.test.tsx`
- Modify: `src/features/settings/TranslationSettingsPanel.tsx`
- Modify: `src/i18n/messages.ts`
- Modify: `src/i18n/messages.test.ts`
- Modify: `src/styles.css:1029-1368,1460-1523`

**Interfaces:**
- Produces: `validateTranslationDraft(value) -> TranslationValidationIssue[]`，issue 包含 `controlId` 和错误 code。
- Produces: `aiProfileFieldId(profileId, field)` 与 `aiHeaderFieldId(profileId, headerId, field)`。
- Produces: 纯受控 `TranslationSettingsPanel`；不直接调用 Tauri 命令。
- Consumes: Task 6 的 `TranslationSettingsDraft`。

- [ ] **Step 1: 写入失败的组件行为测试**

`TranslationSettingsPanel.test.tsx` 覆盖：

```tsx
it('keeps viewed and active AI profiles independent', async () => {
  const user = userEvent.setup();
  renderPanel({ activeAiProfileId: 'profile-a', viewedAiProfileId: 'profile-a' });

  await user.click(screen.getByRole('tab', { name: /Company proxy/ }));

  expect(screen.getByRole('tab', { name: /DeepSeek.*current/i })).toHaveAttribute('aria-selected', 'false');
  expect(screen.getByRole('button', { name: /use this configuration/i })).toBeEnabled();
  expect(onChange).not.toHaveBeenCalledWith(expect.objectContaining({ activeAiProfileId: 'profile-b' }));
});

it('adds and removes custom header rows with stable accessible labels', async () => {
  const user = userEvent.setup();
  renderPanel();
  await user.click(screen.getByRole('button', { name: /add header/i }));
  expect(screen.getByRole('textbox', { name: /header name 1/i })).toHaveFocus();
  await user.type(screen.getByRole('textbox', { name: /header name 1/i }), 'X-Workspace');
  expect(screen.getByRole('button', { name: /remove header X-Workspace/i })).toBeEnabled();
});

it('does not allow the active profile to be deleted', () => {
  renderPanel({ activeAiProfileId: 'profile-a', viewedAiProfileId: 'profile-a' });
  expect(screen.getByRole('button', { name: /delete configuration/i })).toBeDisabled();
  expect(screen.getByText(/choose another configuration or translation API/i)).toBeInTheDocument();
});
```

再覆盖 mode switch、空状态、添加 profile 聚焦、provider editor 复用、Home/End/方向键、测试连接 loading/success/error、删除对话框焦点恢复。

- [ ] **Step 2: 运行组件测试并确认失败**

Run: `npm test -- src/features/settings/TranslationSettingsPanel.test.tsx`

Expected: FAIL，新组件和布局尚不存在。

- [ ] **Step 3: 实现受控主从组件、校验和文案**

`TranslationSettingsPanel` 的主要 props 固定为：

```typescript
type Props = {
  value: TranslationSettingsDraft;
  viewedAiProfileId: string | null;
  viewedProviderId: TranslationProviderId;
  onChange(value: TranslationSettingsDraft): void;
  onViewedAiProfileChange(id: string | null): void;
  onViewedProviderChange(id: TranslationProviderId): void;
  onTestAiProfile(profileId: string): Promise<AiTranslationTestResult>;
  errors: TranslationValidationIssue[];
  onErrorsChange(errors: TranslationValidationIssue[]): void;
  onSave(): void;
  dirty: boolean;
  saving: boolean;
  status: SaveStatus;
  errorMessage: string | null;
};
```

AI list使用 tablist/tab/tabpanel 语义；列表显示名称、模型、当前使用和脏标记。`AiTranslationProfileEditor` 管理字段、Header 行、测试状态和删除确认；`TranslationProviderEditor` 承接现有四 provider 字段。

CSS 使用：

```css
.settings-panel--translation { width: min(920px, 100%); }
.translation-workbench {
  display: grid;
  grid-template-columns: 220px minmax(0, 1fr);
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--surface-raised);
}
@media (max-width: 919px) {
  .translation-workbench { grid-template-columns: 190px minmax(0, 1fr); }
}
@media (max-width: 719px) {
  .translation-workbench { grid-template-columns: 1fr; }
  .translation-workbench[data-mobile-view="list"] .translation-editor,
  .translation-workbench[data-mobile-view="detail"] .translation-config-list { display: none; }
}
```

补齐中英文文案并保持 `messages.test.ts` 的键完全一致。

- [ ] **Step 4: 运行组件和国际化测试**

Run: `npm test -- src/features/settings/TranslationSettingsPanel.test.tsx src/i18n/messages.test.ts`

Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add src/features/settings/AiTranslationProfileEditor.tsx src/features/settings/TranslationProviderEditor.tsx src/features/settings/translationValidation.ts src/features/settings/TranslationSettingsPanel.tsx src/features/settings/TranslationSettingsPanel.test.tsx src/i18n/messages.ts src/i18n/messages.test.ts src/styles.css
git commit -m "界面：重设计翻译设置主从布局"
```

---

### Task 8: 设置页保存、测试连接与焦点集成

**Files:**
- Modify: `src/features/settings/SettingsPage.tsx:60-295`
- Modify: `src/features/settings/SettingsPage.test.tsx`

**Interfaces:**
- Consumes: Task 6 的请求构建/协调函数和 Task 7 组件。
- Produces: 完整页面级保存、离开确认、测试连接、校验聚焦和 query cache 更新行为。

- [ ] **Step 1: 写入失败的页面集成测试**

更新 `loadedSettings` 加入 AI 字段，并增加：

```tsx
it('saves AI mode, active profile, profiles, headers, and existing providers together', async () => {
  getSettings.mockResolvedValue(loadedSettingsWithAi);
  saveTranslationSettings.mockResolvedValue(canonicalAiSettings);
  renderSettings();
  const user = userEvent.setup();

  await openCategory(user, 'Translation');
  await user.click(screen.getByRole('radio', { name: /AI models/i }));
  await user.click(screen.getByRole('tab', { name: /DeepSeek/ }));
  await user.clear(screen.getByRole('textbox', { name: /model name/i }));
  await user.type(screen.getByRole('textbox', { name: /model name/i }), 'deepseek-chat');
  await user.click(screen.getByRole('button', { name: /save translation settings/i }));

  await waitFor(() => expect(saveTranslationSettings).toHaveBeenCalledOnce());
  expect(saveTranslationSettings.mock.calls[0][0]).toMatchObject({
    translationMode: 'ai',
    activeAiProfileId: 'profile-1',
    aiProfiles: [{ id: 'profile-1', model: 'deepseek-chat' }],
  });
});

it('tests the current unsaved AI profile without saving the category', async () => {
  testAiTranslation.mockResolvedValue({ latencyMs: 120 });
  renderSettingsWithAi();
  const user = userEvent.setup();
  await openCategory(user, 'Translation');
  await user.type(screen.getByRole('textbox', { name: /base URL/i }), '/draft');
  await user.click(screen.getByRole('button', { name: /test connection/i }));

  await waitFor(() => expect(testAiTranslation).toHaveBeenCalledOnce());
  expect(saveTranslationSettings).not.toHaveBeenCalled();
  expect(screen.getByText(/120 ms/)).toBeInTheDocument();
});
```

再覆盖：AI 必填错误切换到正确 profile 并聚焦、Header 错误聚焦、保存期间继续编辑不被回包覆盖、删除活动 profile 约束、切 provider 后清空 active AI、离开确认三条路径、920px CSS 断言。

- [ ] **Step 2: 运行页面测试并确认失败**

Run: `npm test -- src/features/settings/SettingsPage.test.tsx`

Expected: FAIL，SettingsPage 仍使用旧 translation props。

- [ ] **Step 3: 集成翻译草稿和命令**

`SettingsPage` 保存前调用 `validateTranslationDraft(draft.translation)`；存在 issue 时：

```typescript
const first = issues[0];
setTranslationErrors(issues);
if (first.kind === 'ai') {
  setViewedAiProfileId(first.profileId);
} else {
  setViewedProviderId(first.providerId);
}
window.setTimeout(() => document.getElementById(first.controlId)?.focus(), 0);
return;
```

把 `testAiTranslation` 作为 `onTestAiProfile` 注入 panel，并用 Task 6 的 `buildAiTestRequest(draft, profileId)` 构建当前未保存 payload。错误 issue 必然属于当前 `draft.translation.mode`，因此只需切换正在查看的 profile/provider 并聚焦，不维护第二套模式状态。保存成功继续调用现有 `reconcileCategorySaveSuccess`；query cache 和 Release 查询失效规则不变。

旧 `viewedProvider` 替换为 `viewedAiProfileId` + `viewedProviderId`；加载设置时分别初始化为 active ID。放弃翻译草稿时清空校验和测试结果，并恢复有效查看项。

- [ ] **Step 4: 运行设置页全部测试和前端构建**

Run: `npm test -- src/features/settings/SettingsPage.test.tsx src/features/settings/TranslationSettingsPanel.test.tsx src/features/settings/settingsDraft.test.ts src/lib/commands.test.ts`

Expected: PASS。

Run: `npm run build`

Expected: PASS，无 TypeScript 错误。

- [ ] **Step 5: 提交**

```bash
git add src/features/settings/SettingsPage.tsx src/features/settings/SettingsPage.test.tsx
git commit -m "功能：接通 AI 翻译设置保存与测试"
```

---

### Task 9: 端到端回归与界面验收

**Files:**
- Modify only if a focused verification exposes a defect: the owning file and its existing focused test.

**Interfaces:**
- Verifies: 从数据库、凭据、运行时、Tauri 命令到设置页面和真实翻译的完整契约。

- [ ] **Step 1: 运行后端相关测试**

Run: `cargo test --test repository_persistence --test settings_persistence --test translation_providers --test translation_blocked --test network_routing`

Expected: PASS；不得忽略失败或只重跑单个成功用例。

- [ ] **Step 2: 运行前端相关测试与构建**

Run: `npm test -- src/features/settings/SettingsPage.test.tsx src/features/settings/TranslationSettingsPanel.test.tsx src/features/settings/settingsDraft.test.ts src/lib/commands.test.ts src/i18n/messages.test.ts`

Expected: PASS。

Run: `npm run build`

Expected: PASS。

- [ ] **Step 3: 执行桌面界面冒烟验收**

Run: `npm run tauri dev`

手工检查：

1. 1440px 及更宽窗口中翻译面板最大 920px、水平居中；其他设置仍为 760px。
2. 分别在 1 个、5 个和 20 个 AI 配置下浏览、选择和编辑；正在查看项不会改变当前使用项。
3. 新增普通 Header 和自定义 Authorization；保存后值被遮罩，重启后状态仍为 configured。
4. 测试连接使用未保存字段，成功/401/429/无效响应反馈位于详情内。
5. 切到传统翻译接口后四个原服务仍可编辑和激活。
6. 窄于 720px 时列表到详情可操作且无横向滚动。
7. 键盘可完成模式、列表、字段、Header、测试、保存和删除对话框操作。

- [ ] **Step 4: 处理冒烟结果**

没有发现缺陷时结束本任务且不创建空提交。发现缺陷时先暂停，在本计划末尾追加一个具备确切文件路径、失败测试、实现代码、验证命令和中文提交信息的修复任务，再按该任务执行；禁止使用通配占位路径提交。
