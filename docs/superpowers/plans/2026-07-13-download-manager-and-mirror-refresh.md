# 下载管理与镜像按钮实时刷新实施计划

> **执行要求：** 使用 `executing-plans` 逐任务执行；每个行为改动先写失败测试，再写最小实现。每项任务完成后运行该项的聚焦测试并使用中文提交信息。

**目标：** 将 Release 文件下载切换为 Rust 后台任务，提供持久化历史、会话内暂停/继续/取消、默认下载目录、下载页面与实时事件；同时修复镜像设置保存后 Release 下载源按钮不刷新。

**架构：** SQLite 保存下载设置与任务快照；`DownloadManager` 在 Tauri `AppState` 中管理本会话控制句柄并启动 Tokio worker；worker 按状态转换写库并发出完整 `download://changed` 事件；React Query 保存前端任务快照，Release 页面只创建任务，下载页只渲染后端状态和发送控制命令。

**技术栈：** Rust、Tokio、reqwest、sqlx/SQLite、Tauri 2 事件与插件、React 18、TypeScript、TanStack React Query、Vitest、Testing Library。

**已确认规格：** `docs/superpowers/specs/2026-07-13-download-manager-and-mirror-refresh-design.md`

---

## Task 1：建立下载设置与任务持久化模型

**文件：**
- 新建：`src-tauri/migrations/0003_download_manager.sql`
- 修改：`src-tauri/src/settings/mod.rs`
- 修改：`src-tauri/src/db/models.rs`
- 修改：`src-tauri/src/db/repository.rs`
- 修改：`src-tauri/tests/settings_persistence.rs`
- 新建：`src-tauri/tests/download_manager.rs`

### 1.1 先写失败的迁移与设置持久化测试

在 `settings_persistence.rs` 增加以下可观察契约：

- 新数据库的 `app_settings.download_directory` 为 `NULL`。
- `SettingsRecord::default()` 的持久化/重开数据库往返保留 `download_directory`。
- 保存网络、镜像、翻译设置时不改变下载目录。
- 新增下载设置保存只改变下载目录，并返回完整 `SettingsView`。

先运行：

```powershell
cargo test --test settings_persistence download_directory -- --nocapture
```

预期：编译失败或断言失败，因为模型、迁移和保存命令尚不存在。

### 1.2 先写失败的任务仓储测试

在 `download_manager.rs` 用内存仓储测试：

- 插入后可按 `created_at DESC, id DESC` 列出完整快照。
- 更新进度保留来源、URL、文件路径等不可变字段。
- 终态写入错误/完成时间符合状态。
- 启动恢复把 `queued/downloading/paused` 改为 `interrupted`，保留历史字节数，返回需删除的临时路径；终态不变。
- Release/project/asset 被删除后任务仍可读取，证明任务表不依赖外键。

任务状态使用 Rust 枚举并通过 `serde(rename_all = "snake_case")` 输出：

```rust
pub enum DownloadStatus {
    Queued,
    Downloading,
    Paused,
    Completed,
    Failed,
    Canceled,
    Interrupted,
}
```

先运行：

```powershell
cargo test --test download_manager repository -- --nocapture
```

预期：编译失败，因为任务模型和仓储 API 尚不存在。

### 1.3 添加迁移

`0003_download_manager.sql`：

```sql
ALTER TABLE app_settings ADD COLUMN download_directory TEXT;

CREATE TABLE download_tasks (
    id TEXT PRIMARY KEY,
    asset_id TEXT NOT NULL,
    project_name TEXT NOT NULL,
    release_tag TEXT NOT NULL,
    file_name TEXT NOT NULL,
    source_id TEXT NOT NULL,
    source_kind TEXT NOT NULL CHECK(source_kind IN ('original', 'mirror')),
    source_name TEXT,
    resolved_url TEXT NOT NULL,
    destination_path TEXT NOT NULL,
    temporary_path TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN (
        'queued', 'downloading', 'paused', 'completed',
        'failed', 'canceled', 'interrupted'
    )),
    bytes_written INTEGER NOT NULL DEFAULT 0 CHECK(bytes_written >= 0),
    total_bytes INTEGER CHECK(total_bytes IS NULL OR total_bytes >= 0),
    error_code TEXT,
    error_message TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    completed_at TEXT
);

CREATE INDEX idx_download_tasks_created_at
    ON download_tasks(created_at DESC, id DESC);
CREATE INDEX idx_download_tasks_status
    ON download_tasks(status);
```

不要给 `asset_id` 增加外键；历史快照必须独立存在。

### 1.4 扩展 Rust 设置与任务模型

- `SettingsRecord`/`SettingsView` 增加 `download_directory: Option<String>`。
- 新增 `SaveDownloadSettingsRequest { download_directory: String }`。
- `SettingsView` 暂时返回持久化值；Task 4 再由 Tauri 层补齐系统默认目录。
- `db/models.rs` 增加 `DownloadTaskRecord`、`DownloadTaskView`、`NewDownloadTask` 和 `DownloadStatus`。
- `DownloadTaskView` 字段按规格使用 `camelCase` 序列化。

### 1.5 实现仓储 API

在 `Repository` 中增加：

```rust
pub async fn insert_download_task(&self, task: &NewDownloadTask) -> Result<DownloadTaskView, RepositoryError>;
pub async fn list_download_tasks(&self) -> Result<Vec<DownloadTaskView>, RepositoryError>;
pub async fn get_download_task(&self, id: &str) -> Result<DownloadTaskRecord, RepositoryError>;
pub async fn mark_download_started(&self, id: &str, total: Option<u64>) -> Result<DownloadTaskView, RepositoryError>;
pub async fn update_download_progress(&self, id: &str, bytes: u64, total: Option<u64>) -> Result<DownloadTaskView, RepositoryError>;
pub async fn update_download_status(&self, id: &str, status: DownloadStatus, error: Option<DownloadFailure>) -> Result<DownloadTaskView, RepositoryError>;
pub async fn interrupt_active_downloads(&self) -> Result<Vec<DownloadTaskRecord>, RepositoryError>;
```

所有状态更新使用带前置状态条件的 SQL，例如暂停仅允许 `status='downloading'`，避免并发控制命令覆盖终态。受影响行数为 0 时返回稳定的非法状态错误，不静默成功。

同时扩展 `get_settings`/`persist_settings` 查询和绑定，确保现有分类保存不会丢下载目录。

### 1.6 运行聚焦测试并提交

```powershell
cargo test --test settings_persistence
cargo test --test download_manager repository -- --nocapture
```

提交：

```powershell
git add src-tauri/migrations/0003_download_manager.sql src-tauri/src/settings/mod.rs src-tauri/src/db/models.rs src-tauri/src/db/repository.rs src-tauri/tests/settings_persistence.rs src-tauri/tests/download_manager.rs
git commit -m "功能：新增下载设置与任务持久化"
```

---

## Task 2：提取下载解析与无覆盖文件预留

**文件：**
- 修改：`src-tauri/src/downloads.rs`
- 修改：`src-tauri/src/db/repository.rs`
- 修改：`src-tauri/tests/asset_download.rs`
- 修改：`src-tauri/tests/download_manager.rs`

### 2.1 写失败测试

覆盖：

- 原始来源解析为 canonical URL、`source_kind=original`、空来源名、canonical client。
- 启用镜像解析并替换全部 `{url}`，保存镜像名与最终 URL，选择 no-proxy client。
- 不存在或已禁用镜像返回 `mirror_not_found`；不存在 asset 返回 `asset_not_found`。
- 同名文件依次预留 `octopus.zip`、`octopus (1).zip`、`octopus (2).zip`。
- 多任务并发预留同名目标时结果唯一。
- 文件名经过路径安全化，不能通过 `/`、`\`、`..` 或绝对路径逃离默认目录。
- 任务目标路径和临时路径都位于已验证的默认目录内。
- 默认目录不存在、不是目录或无法写入时，在发起 HTTP 前失败。

临时文件名应唯一并隐藏，例如：

```text
.<最终文件名>.<task-id>.octopus-part
```

先运行：

```powershell
cargo test --test download_manager create_task -- --nocapture
cargo test --test asset_download -- --nocapture
```

### 2.2 拆分解析逻辑

把当前 `download_asset` 内的来源解析提取为不写文件的函数：

```rust
pub struct ResolvedDownload {
    pub asset_id: String,
    pub project_name: String,
    pub release_tag: String,
    pub file_name: String,
    pub source_id: String,
    pub source_kind: DownloadSourceKind,
    pub source_name: Option<String>,
    pub resolved_url: Url,
    pub route: DownloadRoute,
}

pub async fn resolve_download(
    repo: &Repository,
    asset_id: &str,
    source_id: &str,
) -> Result<ResolvedDownload, DownloadError>;
```

仓储查询一次返回 asset、Release 标签、项目显示名和原始 URL；不要通过多个 DTO 查询拼装。

### 2.3 实现安全目录验证和原子预留

- 使用 `Path`/`PathBuf` 组件处理，不用字符串拼路径。
- 目录选择值必须存在且 `is_dir()`。
- 通过 `OpenOptions::create_new(true)` 原子预留唯一 `.octopus-part`，不要先 `exists()` 再创建。
- 只有成功预留临时文件后才插入 `queued` 任务；插库失败则删除本任务临时文件。
- 最终文件也通过 no-clobber 语义落盘；不能覆盖在下载期间由外部创建的同名文件。

### 2.4 保留现有路由回归覆盖

现有 `asset_download.rs` 中代理、镜像直连、HTTP 失败、目标不覆盖、流式大文件等测试继续通过。此阶段允许保留内部测试 helper，但不能新增对外兼容命令；Task 4 删除旧 Tauri `download_asset`。

### 2.5 验证并提交

```powershell
cargo test --test asset_download
cargo test --test download_manager create_task -- --nocapture
```

提交：

```powershell
git add src-tauri/src/downloads.rs src-tauri/src/db/repository.rs src-tauri/tests/asset_download.rs src-tauri/tests/download_manager.rs
git commit -m "重构：提取下载解析与安全文件预留"
```

---

## Task 3：实现 DownloadManager 状态机与会话内控制

**文件：**
- 新建：`src-tauri/src/download_manager.rs`
- 修改：`src-tauri/src/lib.rs`
- 修改：`src-tauri/tests/download_manager.rs`

### 3.1 写失败的后台下载测试

使用本地可控 HTTP server 和临时目录，逐项测试：

1. 创建任务立即返回 `queued`，worker 随后变为 `downloading` 并最终 `completed`。
2. 多个任务可并发运行，离开任何前端页面不影响 worker。
3. 下载期间更新字节数、总大小和速度计算所需时间戳；没有 `Content-Length` 时 `total_bytes=None`。
4. 暂停会中止当前响应读取、保留临时文件、状态变为 `paused`。
5. 支持 Range：继续发送 `Range: bytes=N-`，只在合法 `206` 且 `Content-Range` 起点等于 N 时追加。
6. 忽略 Range 并返回 `200`：清空临时文件、从头写入，并在任务视图中返回可显示提示代码（例如 `range_restarted`，非失败终态）。
7. `Content-Range`、总大小或临时文件长度不一致时进入 `failed`，绝不拼接。
8. 取消下载删除本任务临时文件、保留其他文件、进入 `canceled`。
9. 完成会 flush/sync 临时文件并 no-clobber 移动为正式文件，进入 `completed`。
10. HTTP、网络、磁盘和重命名错误进入 `failed`，不留下正式文件。
11. `retry` 仅接受 `failed/canceled/interrupted`，保留旧记录并新建 ID、重新解析新任务快照；`completed` 不可重试。
12. 非法状态操作返回稳定错误代码，不修改任务。
13. 启动恢复将遗留活动任务标记 `interrupted` 并只清理其记录的临时文件。

先运行：

```powershell
cargo test --test download_manager worker -- --nocapture
cargo test --test download_manager pause -- --nocapture
cargo test --test download_manager resume -- --nocapture
cargo test --test download_manager cancel -- --nocapture
```

### 3.2 实现控制句柄和 worker

核心结构保持小而明确：

```rust
pub struct DownloadManager {
    repo: Repository,
    network: Arc<RwLock<NetworkClients>>,
    controls: Mutex<HashMap<String, DownloadControl>>,
    notifier: Arc<dyn DownloadNotifier>,
    clock: Arc<dyn Clock>,
}

struct DownloadControl {
    command_tx: watch::Sender<DownloadCommand>,
    join: JoinHandle<()>,
}

enum DownloadCommand { Run, Pause, Cancel }
```

- 测试用 `DownloadNotifier` 收集完整任务快照；Tauri notifier 在 Task 4 实现。
- 每个 task ID 只有一个 worker；控制映射在终态后移除。
- 状态转换与最终事件立即持久化/通知。
- 进度数据库写入和事件最多每 200ms 一次，但响应结束前必须强制写入最后进度。
- 速度只作为视图瞬时字段或前端根据节流快照计算，不写入 SQLite。
- 读块时用固定复用 buffer/bytes stream，不为每次进度通知复制文件内容。

### 3.3 明确原子终态顺序

- `completed`：flush/sync → no-clobber 持久化正式文件 → DB 终态 → 事件。
- `failed`：关闭文件/响应 → 删除或保留临时文件按错误恢复语义处理 → DB 终态 → 事件。
- `canceled`：停止请求 → 关闭文件 → 删除临时文件 → DB 终态 → 事件。
- pause 不是终态，不删除临时文件。

### 3.4 验证并提交

```powershell
cargo test --test download_manager
cargo test --test asset_download
```

提交：

```powershell
git add src-tauri/src/download_manager.rs src-tauri/src/lib.rs src-tauri/tests/download_manager.rs
git commit -m "功能：实现后台下载状态机与任务控制"
```

---

## Task 4：接入 Tauri 命令、事件、目录选择与受控打开

**文件：**
- 修改：`src-tauri/Cargo.toml`
- 修改：`package.json`
- 修改：`src-tauri/src/lib.rs`
- 修改：`src-tauri/src/settings/mod.rs`
- 修改：`src-tauri/capabilities/default.json`
- 修改：`src-tauri/tests/asset_download.rs`
- 修改：`src-tauri/tests/settings_persistence.rs`
- 修改：`src-tauri/tests/download_manager.rs`

### 4.1 写失败测试

覆盖命令边界：

- `start_download`、`list_downloads`、`pause_download`、`resume_download`、`cancel_download`、`retry_download` 返回完整 `DownloadTaskView`。
- notifier 的事件名严格为 `download://changed`，载荷为完整任务快照。
- 未配置下载目录时使用 `app.path().download_dir()`；系统无法提供下载目录时返回明确错误。
- `save_download_settings` 只接受存在的目录并持久化规范路径；拒绝文件和不存在路径。
- `open_download_folder(None)` 只打开当前默认下载目录。
- `open_download_folder(Some(task_id))` 只允许已完成任务的目标父目录；未知、未完成任务拒绝。
- 前端不能提交任意路径给打开命令。
- capability 只增加目录选择与 opener 所需最小权限，不授予任意 shell 执行。

先运行：

```powershell
cargo test --test download_manager tauri_contract -- --nocapture
cargo test --test settings_persistence save_download -- --nocapture
cargo test --test asset_download desktop_capability -- --nocapture
```

### 4.2 接入插件和 AppState

- 添加 `tauri-plugin-opener` Rust 与 npm 依赖。
- `Builder` 注册 opener 插件。
- dialog capability 从仅 `dialog:allow-save` 调整为目录选择所需 `dialog:allow-open`；保留最小权限。
- opener 不向前端暴露通用 API：只在 Rust `open_download_folder` 内调用，并在后端先按任务/设置解析允许路径。
- `AppState` 增加 `Arc<DownloadManager>`。
- setup 顺序：初始化 repo → 恢复并中断遗留任务/清理临时文件 → 解析有效默认目录 → 创建 manager → `manage(AppState)`。

### 4.3 新增命令并删除旧命令

在 `generate_handler!` 注册已确认的八个命令：

```text
start_download
list_downloads
pause_download
resume_download
cancel_download
retry_download
save_download_settings
open_download_folder
```

从 handler 和公共前端契约中删除旧 `download_asset(asset_id, source_id, destination)`；不留别名或兼容层。

### 4.4 实现默认目录回退

后端提供单一解析函数：持久化目录存在时返回它；为空时从 `AppHandle.path().download_dir()` 得到系统默认。`get_settings` 和所有保存分类都返回解析后的 `downloadDirectory`，前端始终获得可显示的完整路径。只有用户明确保存选择后才写入 SQLite。

### 4.5 验证并提交

```powershell
cargo test --test download_manager
cargo test --test settings_persistence
cargo test --test asset_download
npm install
```

提交：

```powershell
git add package.json package-lock.json src-tauri/Cargo.toml src-tauri/Cargo.lock src-tauri/src/lib.rs src-tauri/src/settings/mod.rs src-tauri/capabilities/default.json src-tauri/tests
git commit -m "功能：接入下载命令事件与目录操作"
```

---

## Task 5：建立前端下载契约与单例事件缓存

**文件：**
- 新建：`src/models/download.ts`
- 修改：`src/models/settings.ts`
- 修改：`src/lib/commands.ts`
- 修改：`src/lib/commands.test.ts`
- 新建：`src/features/downloads/downloadQueries.ts`
- 新建：`src/features/downloads/downloadQueries.test.ts`
- 修改：`src/app/App.tsx`

### 5.1 写失败的命令映射测试

精确断言 `invoke` 名称和参数：

```ts
startDownload(assetId, sourceId)
listDownloads()
pauseDownload(taskId)
resumeDownload(taskId)
cancelDownload(taskId)
retryDownload(taskId)
saveDownloadSettings({ downloadDirectory })
openDownloadFolder(taskId | null)
```

`DownloadTask` 类型包含规格中的所有持久化字段，以及后端提供的当前速度/提示字段；状态为封闭 union，UI 不接受任意字符串。

删除旧 `downloadAsset` 测试和实现。

### 5.2 写失败的缓存事件测试

测试：

- 初次 query 使用 `listDownloads`。
- 应用生命周期只注册一次 `listen<DownloadTask>('download://changed')`。
- 事件按 ID 替换已有任务；新任务按 `createdAt DESC` 插入。
- 卸载时调用 unlisten，React Strict Mode 下不重复遗留监听器。
- 不使用轮询。
- 活动计数只统计 `downloading` 与 `paused`，不统计 `queued` 或终态。

先运行：

```powershell
npm test -- src/lib/commands.test.ts src/features/downloads/downloadQueries.test.ts
```

### 5.3 实现类型、命令和 query bridge

- `src/models/download.ts` 作为唯一下载前端模型来源。
- `downloadQueries.ts` 导出 query key、query options、事件 merge 纯函数与 `useDownloadEvents`。
- `App.tsx` 在 QueryClientProvider 下调用一次 `useDownloadEvents`；不要在下载页挂监听，否则离开页面会丢事件。
- 命令成功返回的任务也立即写入同一缓存，事件到达时幂等覆盖。

### 5.4 验证并提交

```powershell
npm test -- src/lib/commands.test.ts src/features/downloads/downloadQueries.test.ts
```

提交：

```powershell
git add src/models/download.ts src/models/settings.ts src/lib/commands.ts src/lib/commands.test.ts src/features/downloads/downloadQueries.ts src/features/downloads/downloadQueries.test.ts src/app/App.tsx
git commit -m "功能：建立前端下载命令与实时缓存"
```

---

## Task 6：实现下载设置分类

**文件：**
- 修改：`src/features/settings/settingsDraft.ts`
- 修改：`src/features/settings/settingsDraft.test.ts`
- 修改：`src/features/settings/SettingsCategoryNav.tsx`
- 新建：`src/features/settings/DownloadSettingsPanel.tsx`
- 修改：`src/features/settings/SettingsPage.tsx`
- 修改：`src/features/settings/SettingsPage.test.tsx`
- 修改：`src/models/settings.ts`
- 修改：`src/i18n/messages.ts`
- 修改：`src/i18n/messages.test.ts`

### 6.1 写失败的 draft 测试

- 分类顺序为 `general/network/downloads/mirrors/translation`。
- `SettingsDraft` 包含 `downloadDirectory`。
- 下载分类 dirty/reset/reconcile 逻辑与其他持久化分类一致。
- `buildDownloadRequest` 发送所选完整路径。
- 保存下载设置期间用户又选择其他目录时，只把已提交值设为 baseline，不覆盖新草稿。

### 6.2 写失败的设置页面测试

mock `@tauri-apps/plugin-dialog` 的 `open({ directory: true, multiple: false })`：

- 页面显示只读完整目录、`选择文件夹`、`打开`、重启语义和保存按钮。
- 取消选择不修改草稿。
- 选择目录后进入 dirty 状态，保存调用 `saveDownloadSettings`。
- `打开`调用 `openDownloadFolder(null)`，不把路径发给命令。
- 离开有未保存下载设置的分类沿用现有未保存确认对话框。
- 下载设置保存不失效 releases query。

先运行：

```powershell
npm test -- src/features/settings/settingsDraft.test.ts src/features/settings/SettingsPage.test.tsx src/i18n/messages.test.ts
```

### 6.3 实现分类与面板

- 分类名称使用 `downloads`，避免与顶级 `download` view 混淆。
- `DownloadSettingsPanel` 保持路径只读，只允许目录选择器写入。
- 保存状态复用现有 `SaveState`、错误展示和未保存对话框模式，不建立第二套表单状态约定。
- 所有按钮和提示提供中英文消息。

### 6.4 验证并提交

```powershell
npm test -- src/features/settings/settingsDraft.test.ts src/features/settings/SettingsPage.test.tsx src/i18n/messages.test.ts
```

提交：

```powershell
git add src/features/settings src/models/settings.ts src/i18n/messages.ts src/i18n/messages.test.ts
git commit -m "功能：新增默认下载位置设置"
```

---

## Task 7：实现下载页与顶级导航

**文件：**
- 修改：`src/app/AppNavigation.tsx`
- 修改：`src/app/AppNavigation.test.tsx`
- 修改：`src/app/App.tsx`
- 修改：`src/app/App.test.tsx`
- 新建：`src/features/downloads/DownloadPage.tsx`
- 新建：`src/features/downloads/DownloadPage.test.tsx`
- 修改：`src/i18n/messages.ts`
- 修改：`src/styles.css`

### 7.1 写失败的导航测试

- 按钮严格按“项目、下载、设置”顺序。
- `AppView` 支持 `'downloads'`。
- 点击下载报告 `onChange('downloads')` 并设置 `aria-current=page`。
- 角标只显示活动任务数，具有可访问名称，不只用颜色表达。
- 在项目、下载、设置之间切换仍始终只有一个非嵌套 `main` landmark。
- 项目和 Release 选择跨下载/设置导航保留，不触发额外项目加载。

### 7.2 写失败的 DownloadPage 行为测试

覆盖全部状态与操作矩阵：

- 页头、说明、默认目录、修改位置、打开下载文件夹。
- 筛选：全部、进行中、已完成、失败与取消。
- `queued/downloading/paused/completed/failed/canceled/interrupted` 均显示文字状态。
- 有总大小显示百分比；无总大小只显示字节数和不确定进度，不伪造百分比。
- 下载中显示暂停/取消；暂停显示继续/取消；完成显示打开文件夹；失败/取消/中断显示重新下载。
- 完整最终 URL 和完成路径存在于可选择文本/可访问名称中，视觉可截断但不能从 DOM 删除。
- 失败显示错误和恢复建议。
- 只有活动任务时显示总速度。
- 控制命令 pending 时只禁用对应任务的操作，不阻塞其他任务。
- `aria-live="polite"` 播报节流后的状态，不为每个网络块增加节点。

先运行：

```powershell
npm test -- src/app/AppNavigation.test.tsx src/features/downloads/DownloadPage.test.tsx src/app/App.test.tsx
```

### 7.3 实现页面和交互

- 页面直接消费 `['downloads']` query；合法操作以明确状态 switch 生成，不通过“有无字段”猜状态。
- “修改位置”调用 `onNavigateSettings('downloads')`；`App` 保存待打开设置分类并切换 view。
- “打开下载文件夹”和完成任务“打开文件夹”调用受控后端命令。
- 角标来自同一 query 缓存，避免局部计数漂移。

### 7.4 样式实现

按已确认原型 `.superpowers/brainstorm/961-1783920529/content/download-manager-ui-v2.html` 实现：

- 复用现有 CSS token、58px 导航和紧凑桌面密度。
- 操作目标至少 44×44px，焦点清晰。
- URL/路径 `user-select: text`，ellipsis 与 focus/hover 完整提示兼容。
- 状态有图标/文字，不只依赖颜色。
- `prefers-reduced-motion` 下禁用装饰性进度动画。

### 7.5 验证并提交

```powershell
npm test -- src/app/AppNavigation.test.tsx src/features/downloads/DownloadPage.test.tsx src/app/App.test.tsx
```

提交：

```powershell
git add src/app src/features/downloads src/i18n/messages.ts src/styles.css
git commit -m "功能：新增下载管理页面与导航"
```

---

## Task 8：Release 按钮切换为后台任务并修复镜像实时刷新

**文件：**
- 修改：`src/features/releases/ContentPage.tsx`
- 修改：`src/features/releases/ContentPage.test.tsx`
- 修改：`src/features/settings/SettingsPage.tsx`
- 修改：`src/features/settings/SettingsPage.test.tsx`
- 修改：`src/lib/commands.ts`
- 删除旧保存对话框相关导入/测试 mock

### 8.1 写失败的 Release 创建任务测试

- 点击原始/镜像按钮调用 `startDownload(asset.id, source.id)`。
- 不再调用 dialog `save`，不传 destination。
- 命令返回后显示短暂“已加入下载”，不跳转下载页。
- 创建失败显示现有可访问错误通知，按钮恢复可用。
- 同一 asset 的创建 pending 只禁用该行，其他 asset 仍可创建。
- 返回任务立即合入下载缓存，导航角标更新。

### 8.2 写失败的镜像失效测试

构造保存镜像设置场景，断言：

- 仅 `category === 'mirrors'` 调用并等待 `queryClient.invalidateQueries({ queryKey: ['releases'] })`。
- invalidation promise 完成前不显示保存成功。
- network、downloads、translation 保存不失效 releases。
- 保存后返回项目页时重新获取的 Release DTO 新镜像按钮已显示。

先运行：

```powershell
npm test -- src/features/releases/ContentPage.test.tsx src/features/settings/SettingsPage.test.tsx
```

### 8.3 实现 clean cutover

- 用 `startDownload` 替换 `downloadAsset` 与保存对话框流程。
- 删除 `@tauri-apps/plugin-dialog` 的 `save` 使用和相应 mock；目录选择的 `open` 仍由下载设置使用。
- 在 `SettingsPage.applySaveSuccess` 将错误条件改成：

```ts
if (category === 'mirrors') {
  await queryClient.invalidateQueries({ queryKey: ['releases'] });
}
```

- 网络/翻译/下载设置不触发 Release 刷新。

### 8.4 验证并提交

```powershell
npm test -- src/features/releases/ContentPage.test.tsx src/features/settings/SettingsPage.test.tsx src/app/App.test.tsx
```

提交：

```powershell
git add src/features/releases src/features/settings/SettingsPage.tsx src/features/settings/SettingsPage.test.tsx src/lib/commands.ts
git commit -m "修复：实时刷新镜像按钮并后台创建下载"
```

---

## Task 9：更新确定性 UI fixture 与端到端桌面验收

**文件：**
- 修改：`src-tauri/tests/ui_fixture.rs`
- 修改：`src/app/staticPrototype.test.ts`
- 按需修改：测试 fixture 的允许清理文件白名单

### 9.1 写失败的 fixture 测试

fixture 应可确定性生成：

- 一个完成任务，包含真实目标文件和原始来源 URL。
- 一个失败任务，包含镜像名称、最终镜像 URL 和错误。
- 一个启动前活动任务，经恢复后显示 `interrupted`，临时文件被清理。
- 默认下载目录指向隔离 fixture 目录。

继续保持 fixture reset 的安全边界：只删除精确白名单文件和精确隐藏 `.octopus-part` 模式，不递归删除目录，不跟随链接/reparse point。

### 9.2 更新静态结构约束

`staticPrototype.test.ts` 只检查稳定的结构/可访问性契约，不检查像素值或源代码文本：

- 三个顶级导航目的地。
- 下载页单一 `main`。
- 下载路径和 URL 可选择。
- 无嵌套 main。

### 9.3 运行桌面 smoke test

先运行：

```powershell
cargo test --test ui_fixture
npm test -- src/app/staticPrototype.test.ts
```

然后使用隔离的 `OCTOPUS_UI_FIXTURE_DIR` 启动 Tauri，实际验证：

1. 导航顺序和下载页渲染。
2. 选择/保存/打开默认目录。
3. 从 Release 原始按钮创建任务且不弹保存框。
4. 下载进度事件实时更新。
5. 暂停、继续、取消真实改变请求与文件。
6. 完成任务打开父目录。
7. 保存新启用镜像后返回项目页按钮出现。
8. 关闭并重启隔离应用后，活动任务显示已中断且临时文件已清理。

### 9.4 提交

```powershell
git add src-tauri/tests/ui_fixture.rs src/app/staticPrototype.test.ts
git commit -m "测试：覆盖下载管理桌面交互"
```

---

## Task 10：最终回归、清理与交付核验

**文件：**
- 检查所有本计划修改文件
- 仅在行为或命令契约确有变化时更新相关现有测试说明；不新增无请求文档

### 10.1 搜索并移除旧路径

确认不存在：

- `download_asset` Tauri handler。
- 前端 `downloadAsset`。
- Release 下载使用 dialog `save`。
- 任意路径 opener 前端调用。
- 下载轮询 interval。
- 为旧下载 API 保留的 alias/re-export。

确认仅目录选择仍使用 dialog open，后端是唯一 opener 调用方。

### 10.2 运行前端聚焦全套

```powershell
npm test -- src/lib/commands.test.ts src/features/downloads/downloadQueries.test.ts src/features/downloads/DownloadPage.test.tsx src/features/settings/settingsDraft.test.ts src/features/settings/SettingsPage.test.tsx src/features/releases/ContentPage.test.tsx src/app/AppNavigation.test.tsx src/app/App.test.tsx src/i18n/messages.test.ts src/app/staticPrototype.test.ts
npm run build
```

### 10.3 运行后端聚焦全套

```powershell
cargo test --test download_manager
cargo test --test asset_download
cargo test --test settings_persistence
cargo test --test network_routing
cargo test --test ui_fixture
cargo check
```

### 10.4 最终验收矩阵

逐条对照已确认规格第 13 节，记录实际证据：

- 导航、创建后台任务、离页继续。
- 进度/速度/来源/URL/路径。
- pause/resume/cancel 与 Range/200 fallback。
- no-clobber 和失败/取消文件安全。
- 历史、重启 interrupted、默认目录。
- 镜像实时按钮。
- 原始代理与镜像 no-proxy。
- 现有翻译、同步、设置行为。

任何一项没有测试或桌面 smoke 证据都不宣称完成。

### 10.5 最终提交

只在清理阶段确有变更时提交：

```powershell
git add <本阶段实际修改文件>
git commit -m "维护：完成下载管理回归清理"
```
