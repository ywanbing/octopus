# Repository Sync Cancellation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让用户能够在确认后真正取消手动同步和新增仓库后的首次自动同步，并原子恢复同步前的仓库状态与 Release 数据。

**Architecture:** Rust 侧以 `SyncManager` 按 `project_id` 管理取消令牌、提交阶段锁、可重试恢复上下文和完成通知；Provider 请求与未提交 SQLx 事务分别和取消令牌通过有偏 `tokio::select!` 竞争，提交阶段锁线性化“接受取消”与“开始提交”。取消时丢弃 Future 触发回滚并恢复完整 `sync_state` 快照，恢复失败则保留活动任务供再次取消。React 侧将同步按钮切换为带确认框的取消入口，首次自动同步复用相同 mutation。

**Tech Stack:** Rust 2021、Tokio、tokio-util `CancellationToken`、SQLx/SQLite、Tauri 2、React 18、TypeScript、TanStack Query 5、Ant Design 5、Vitest/Testing Library。

## Global Constraints

- 覆盖仓库详情页手动同步和新增仓库后的首次自动同步。
- 点击“取消同步”后必须二次确认。
- 取消成功后恢复同步前状态；不新增 `cancelled` 同步状态，也不计为失败。
- 已有 Release、资源、最新版本指针、上次成功时间、错误字段、HTTP 游标和重试计数均不得改变。
- 不同仓库允许并行同步；同一仓库只允许一个活动同步。
- 取消命令必须幂等；确认期间自然完成的同步结果不得被撤销。
- 所有提交信息使用中文。

---

## File Map

- `src-tauri/src/db/models.rs`：将 `SyncStateRecord` 扩展为可完整恢复的数据库快照。
- `src-tauri/src/db/repository.rs`：提供完整状态恢复、可暂存后提交的事务化批量同步写入，并让现有批量写入复用同一事务实现。
- `src-tauri/src/sync/mod.rs`：实现 `SyncManager`、同步互斥、取消/提交线性化和可重试恢复逻辑。
- `src-tauri/src/lib.rs`：把管理器注入 `AppState`，暴露 `cancel_sync_project` 并注册命令。
- `src-tauri/Cargo.toml`、`src-tauri/Cargo.lock`：增加直接使用的 `tokio-util` 依赖并锁定版本。
- `src-tauri/tests/sync_cancellation.rs`：覆盖事务原子性、真实 Future 取消、状态恢复、互斥和幂等。
- `src-tauri/tests/sync_retry_state.rs`：迁移现有 `sync_project` 调用到管理器参数，确保原失败/重试规则不回归。
- `src/lib/commands.ts`、`src/lib/commands.test.ts`：增加取消命令边界。
- `src/i18n/messages.ts`、`src/i18n/messages.test.ts`：增加中英文取消、确认、加载和失败文案。
- `src/features/releases/ContentPage.tsx`：渲染取消按钮、确认框和失败反馈。
- `src/app/App.tsx`、`src/app/App.test.tsx`：连接同步/取消 mutations，准确刷新项目缓存，并让首次同步复用详情页控制。

---

### Task 1: Atomic repository writes and exact state restoration

**Files:**
- Modify: `src-tauri/src/db/models.rs:37-40`
- Modify: `src-tauri/src/db/repository.rs:317-354,563-600`
- Create: `src-tauri/tests/sync_cancellation.rs`

**Interfaces:**
- Consumes: `ProjectRecord`, `FetchResult`, `CanonicalRelease`, existing SQLite schema.
- Produces: `Repository::apply_sync_result(&ProjectRecord, &FetchResult, &str)`, `Repository::restore_sync_state(&str, &str, Option<&SyncStateRecord>)`, and a complete `SyncStateRecord` snapshot used by Task 2.

- [ ] **Step 1: Write failing state-restoration and transaction tests**

Create `src-tauri/tests/sync_cancellation.rs` with these fixtures and first two tests:

```rust
use octopus_lib::db::repository::Repository;
use octopus_lib::providers::{CanonicalRelease, FetchResult, SourceKind};
use sqlx::sqlite::SqliteConnectOptions;
use sqlx::SqlitePool;
use tempfile::TempDir;

async fn file_repo() -> (TempDir, std::path::PathBuf, Repository) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("sync-cancellation.sqlite");
    let repo = Repository::new_file(&path).await.unwrap();
    (dir, path, repo)
}

fn release(tag: &str) -> CanonicalRelease {
    CanonicalRelease {
        source: SourceKind::Github,
        external_id: tag.into(),
        tag_name: tag.into(),
        title: Some(tag.into()),
        original_body: format!("notes for {tag}"),
        published_at: Some("2026-07-17T00:00:00Z".into()),
        source_url: Some(format!("https://github.com/acme/octopus/releases/tag/{tag}")),
        author_name: Some("acme".into()),
        is_draft: false,
        is_prerelease: false,
        metadata_json: "{}".into(),
        assets: vec![],
    }
}

#[tokio::test]
async fn restore_sync_state_reinstates_every_column_and_deletes_a_new_state() {
    let repo = Repository::new_in_memory().await.unwrap();
    let group = repo.ensure_default_group().await.unwrap();
    let project = repo.add_or_move_project(&group.id, SourceKind::Github, "acme", "octopus").await.unwrap();

    repo.upsert_sync_state(
        "project", &project.id, "github", "retrying", 2,
        Some("2026-07-16T00:00:00Z"), Some("2026-07-17T01:00:00Z"),
        Some("2026-07-17T01:02:00Z"), Some("transient"), Some("network"),
        Some("etag-before"), Some("modified-before"), Some(503),
    ).await.unwrap();
    let before = repo.get_sync_state("project", &project.id).await.unwrap().unwrap();

    repo.upsert_sync_state(
        "project", &project.id, "github", "syncing", 2,
        None, None, None, None, None, None, None, None,
    ).await.unwrap();
    repo.restore_sync_state("project", &project.id, Some(&before)).await.unwrap();
    assert_eq!(repo.get_sync_state("project", &project.id).await.unwrap(), Some(before));

    let fresh = repo.add_or_move_project(&group.id, SourceKind::Github, "acme", "fresh").await.unwrap();
    repo.upsert_sync_state(
        "project", &fresh.id, "github", "syncing", 0,
        None, None, None, None, None, None, None, None,
    ).await.unwrap();
    repo.restore_sync_state("project", &fresh.id, None).await.unwrap();
    assert_eq!(repo.get_sync_state("project", &fresh.id).await.unwrap(), None);
}

#[tokio::test]
async fn apply_sync_result_rolls_back_the_whole_batch_when_a_later_release_fails() {
    let (_dir, path, repo) = file_repo().await;
    let group = repo.ensure_default_group().await.unwrap();
    let project_view = repo.add_or_move_project(&group.id, SourceKind::Github, "acme", "octopus").await.unwrap();
    let project = repo.get_project_record(&project_view.id).await.unwrap();

    let options = SqliteConnectOptions::new().filename(&path);
    let test_pool = SqlitePool::connect_with(options).await.unwrap();
    sqlx::query(
        "CREATE TRIGGER reject_v2 BEFORE INSERT ON releases \
         WHEN NEW.tag_name='v2.0.0' BEGIN SELECT RAISE(ABORT, 'forced second release failure'); END",
    ).execute(&test_pool).await.unwrap();

    let result = FetchResult {
        releases: vec![release("v1.0.0"), release("v2.0.0")],
        etag: Some("etag-new".into()),
        last_modified: None,
        http_status: 200,
    };
    assert!(repo.apply_sync_result(&project, &result, "2026-07-17T02:00:00Z").await.is_err());
    assert_eq!(repo.count_releases_for_project(&project.id).await.unwrap(), 0);
    assert_eq!(repo.project_view(&project.id).await.unwrap().latest_release_id, None);
    assert_eq!(repo.get_sync_state("project", &project.id).await.unwrap(), None);
}
```

- [ ] **Step 2: Run the new tests and verify RED**

Run:

```bash
cargo test --manifest-path src-tauri/Cargo.toml --test sync_cancellation
```

Expected: compilation fails because `SyncStateRecord` is not `PartialEq`, lacks the full snapshot fields, and `restore_sync_state` / `apply_sync_result` do not exist.

- [ ] **Step 3: Expand `SyncStateRecord` to a full, comparable snapshot**

Replace the current four-field record in `src-tauri/src/db/models.rs` with:

```rust
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SyncStateRecord {
    pub id: String,
    pub entity_type: String,
    pub entity_id: String,
    pub source: String,
    pub status: String,
    pub etag: Option<String>,
    pub last_modified: Option<String>,
    pub last_http_status: Option<i64>,
    pub attempt_count: i64,
    pub last_success_at: Option<String>,
    pub last_failure_at: Option<String>,
    pub next_retry_at: Option<String>,
    pub error_kind: Option<String>,
    pub error_message: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}
```

Update `Repository::get_sync_state` so its mapper fills every field with the exact database column name:

```rust
.map(|r| SyncStateRecord {
    id: r.get("id"),
    entity_type: r.get("entity_type"),
    entity_id: r.get("entity_id"),
    source: r.get("source"),
    status: r.get("status"),
    etag: r.get("etag"),
    last_modified: r.get("last_modified"),
    last_http_status: r.get("last_http_status"),
    attempt_count: r.get("attempt_count"),
    last_success_at: r.get("last_success_at"),
    last_failure_at: r.get("last_failure_at"),
    next_retry_at: r.get("next_retry_at"),
    error_kind: r.get("error_kind"),
    error_message: r.get("error_message"),
    created_at: r.get("created_at"),
    updated_at: r.get("updated_at"),
})
```

- [ ] **Step 4: Add exact restore semantics**

Add this method to `impl Repository`:

```rust
pub async fn restore_sync_state(
    &self,
    entity_type: &str,
    entity_id: &str,
    snapshot: Option<&SyncStateRecord>,
) -> Result<(), RepositoryError> {
    match snapshot {
        Some(state) => {
            sqlx::query(
                "INSERT INTO sync_state(
                    id,entity_type,entity_id,source,status,etag,last_modified,last_http_status,
                    attempt_count,last_success_at,last_failure_at,next_retry_at,error_kind,error_message,
                    created_at,updated_at
                 ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
                 ON CONFLICT(entity_type,entity_id) DO UPDATE SET
                    id=excluded.id,source=excluded.source,status=excluded.status,etag=excluded.etag,
                    last_modified=excluded.last_modified,last_http_status=excluded.last_http_status,
                    attempt_count=excluded.attempt_count,last_success_at=excluded.last_success_at,
                    last_failure_at=excluded.last_failure_at,next_retry_at=excluded.next_retry_at,
                    error_kind=excluded.error_kind,error_message=excluded.error_message,
                    created_at=excluded.created_at,updated_at=excluded.updated_at",
            )
            .bind(&state.id)
            .bind(&state.entity_type)
            .bind(&state.entity_id)
            .bind(&state.source)
            .bind(&state.status)
            .bind(&state.etag)
            .bind(&state.last_modified)
            .bind(state.last_http_status)
            .bind(state.attempt_count)
            .bind(&state.last_success_at)
            .bind(&state.last_failure_at)
            .bind(&state.next_retry_at)
            .bind(&state.error_kind)
            .bind(&state.error_message)
            .bind(&state.created_at)
            .bind(&state.updated_at)
            .execute(&self.pool)
            .await?;
        }
        None => {
            sqlx::query("DELETE FROM sync_state WHERE entity_type=? AND entity_id=?")
                .bind(entity_type)
                .bind(entity_id)
                .execute(&self.pool)
                .await?;
        }
    }
    Ok(())
}
```

- [ ] **Step 5: Extract connection-scoped write helpers**

In `src-tauri/src/db/repository.rs`, import `SqliteConnection` and add three private functions outside `impl Repository`. Move the current SQL bodies into them so both existing public methods and batch sync use one implementation:

```rust
async fn upsert_release_with_assets_on(
    connection: &mut sqlx::SqliteConnection,
    project_id: &str,
    release: &CanonicalRelease,
) -> Result<String, RepositoryError> {
    if release.is_draft { return Ok(String::new()); }
    let now = now();
    let checksum = checksum(&release.original_body);
    let existing = sqlx::query("SELECT id FROM releases WHERE project_id=? AND tag_name=?")
        .bind(project_id).bind(&release.tag_name)
        .fetch_optional(&mut *connection).await?;
    let id = existing.map(|row| row.get::<String, _>("id"))
        .unwrap_or_else(|| Uuid::new_v4().to_string());
    sqlx::query("INSERT INTO releases(id,project_id,source,external_id,tag_name,title,original_body,published_at,source_url,author_name,is_draft,is_prerelease,checksum,metadata_json,fetched_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(project_id,tag_name) DO UPDATE SET external_id=excluded.external_id,title=excluded.title,original_body=excluded.original_body,published_at=excluded.published_at,source_url=excluded.source_url,author_name=excluded.author_name,is_prerelease=excluded.is_prerelease,checksum=excluded.checksum,metadata_json=excluded.metadata_json,fetched_at=excluded.fetched_at,updated_at=excluded.updated_at")
        .bind(&id).bind(project_id).bind(release.source.as_str()).bind(&release.external_id)
        .bind(&release.tag_name).bind(&release.title).bind(&release.original_body)
        .bind(&release.published_at).bind(&release.source_url).bind(&release.author_name)
        .bind(release.is_draft as i64).bind(release.is_prerelease as i64).bind(&checksum)
        .bind(&release.metadata_json).bind(&now).bind(&now)
        .execute(&mut *connection).await?;
    for asset in &release.assets {
        sqlx::query("INSERT INTO release_assets(id,release_id,external_id,name,download_url,content_type,size_bytes,download_count,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(release_id,external_id) DO UPDATE SET name=excluded.name,download_url=excluded.download_url,content_type=excluded.content_type,size_bytes=excluded.size_bytes,download_count=excluded.download_count,updated_at=excluded.updated_at")
            .bind(Uuid::new_v4().to_string()).bind(&id).bind(&asset.external_id).bind(&asset.name)
            .bind(&asset.download_url).bind(&asset.content_type).bind(asset.size_bytes)
            .bind(asset.download_count).bind(&now).bind(&now)
            .execute(&mut *connection).await?;
    }
    sqlx::query("INSERT INTO translations(id,release_id,language,provider_id,source_hash,status,blocked_reason,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(release_id,language) DO UPDATE SET source_hash=CASE WHEN translations.status='ready' THEN translations.source_hash ELSE excluded.source_hash END,status=CASE WHEN translations.status='ready' THEN translations.status ELSE 'blocked' END,blocked_reason=CASE WHEN translations.status='ready' THEN translations.blocked_reason ELSE 'provider_unconfigured' END,updated_at=excluded.updated_at")
        .bind(Uuid::new_v4().to_string()).bind(&id).bind("zh-CN").bind("unconfigured")
        .bind(&checksum).bind("blocked").bind("provider_unconfigured").bind(&now).bind(&now)
        .execute(&mut *connection).await?;
    Ok(id)
}

async fn prune_releases_for_project_on(
    connection: &mut sqlx::SqliteConnection,
    project_id: &str,
) -> Result<(), RepositoryError> {
    sqlx::query("DELETE FROM releases WHERE project_id=? AND id NOT IN (SELECT id FROM releases WHERE project_id=? ORDER BY published_at DESC NULLS LAST, updated_at DESC, id DESC LIMIT ?)")
        .bind(project_id).bind(project_id).bind(RELEASE_RETENTION_LIMIT)
        .execute(&mut *connection).await?;
    sqlx::query("UPDATE projects SET latest_release_id=(SELECT id FROM releases WHERE project_id=? ORDER BY published_at DESC NULLS LAST, updated_at DESC, id DESC LIMIT 1) WHERE id=?")
        .bind(project_id).bind(project_id).execute(&mut *connection).await?;
    Ok(())
}

#[allow(clippy::too_many_arguments)]
async fn upsert_sync_state_on(
    connection: &mut sqlx::SqliteConnection,
    entity_type: &str,
    entity_id: &str,
    source: &str,
    status: &str,
    attempt_count: i64,
    last_success_at: Option<&str>,
    last_failure_at: Option<&str>,
    next_retry_at: Option<&str>,
    error_kind: Option<&str>,
    error_message: Option<&str>,
    etag: Option<&str>,
    last_modified: Option<&str>,
    http_status: Option<i64>,
) -> Result<(), RepositoryError> {
    let timestamp = now();
    sqlx::query("INSERT INTO sync_state(id,entity_type,entity_id,source,status,attempt_count,last_success_at,last_failure_at,next_retry_at,error_kind,error_message,etag,last_modified,last_http_status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(entity_type,entity_id) DO UPDATE SET status=excluded.status,attempt_count=excluded.attempt_count,last_success_at=COALESCE(excluded.last_success_at,sync_state.last_success_at),last_failure_at=excluded.last_failure_at,next_retry_at=excluded.next_retry_at,error_kind=excluded.error_kind,error_message=excluded.error_message,etag=COALESCE(excluded.etag,sync_state.etag),last_modified=COALESCE(excluded.last_modified,sync_state.last_modified),last_http_status=COALESCE(excluded.last_http_status,sync_state.last_http_status),updated_at=excluded.updated_at")
        .bind(Uuid::new_v4().to_string()).bind(entity_type).bind(entity_id).bind(source)
        .bind(status).bind(attempt_count).bind(last_success_at).bind(last_failure_at)
        .bind(next_retry_at).bind(error_kind).bind(error_message).bind(etag)
        .bind(last_modified).bind(http_status).bind(&timestamp).bind(&timestamp)
        .execute(&mut *connection).await?;
    Ok(())
}
```

Change the existing public `upsert_release_with_assets`, `prune_releases_for_project`, and `upsert_sync_state` methods to start a transaction, call the corresponding helper, and commit. Preserve their current signatures so unrelated callers do not change.

- [ ] **Step 6: Add transactional `apply_sync_result`**

Import `FetchResult` in `repository.rs`, then add:

```rust
pub async fn apply_sync_result(
    &self,
    project: &ProjectRecord,
    result: &FetchResult,
    synced_at: &str,
) -> Result<(), RepositoryError> {
    let mut transaction = self.pool.begin().await?;
    if result.http_status != 304 {
        for release in &result.releases {
            upsert_release_with_assets_on(&mut transaction, &project.id, release).await?;
        }
    }
    prune_releases_for_project_on(&mut transaction, &project.id).await?;
    upsert_sync_state_on(
        &mut transaction,
        "project", &project.id, project.source.as_str(), "ready", 0,
        Some(synced_at), None, None, None, None,
        result.etag.as_deref(), result.last_modified.as_deref(),
        Some(result.http_status as i64),
    ).await?;
    transaction.commit().await?;
    Ok(())
}
```

- [ ] **Step 7: Run focused repository tests and verify GREEN**

Run:

```bash
cargo test --manifest-path src-tauri/Cargo.toml --test sync_cancellation
cargo test --manifest-path src-tauri/Cargo.toml --test repository_persistence
```

Expected: both test binaries pass; the forced second-release failure leaves zero committed releases.

- [ ] **Step 8: Commit the repository boundary**

```bash
git add src-tauri/src/db/models.rs src-tauri/src/db/repository.rs src-tauri/tests/sync_cancellation.rs
git commit -m "功能：为仓库同步增加原子写入与状态恢复"
```

---

### Task 2: Cancellable sync manager and Tauri command

**Files:**
- Modify: `src-tauri/Cargo.toml`
- Modify: `src-tauri/Cargo.lock`
- Modify: `src-tauri/src/sync/mod.rs`
- Modify: `src-tauri/src/lib.rs:58-87,255-325`
- Modify: `src-tauri/tests/sync_cancellation.rs`
- Modify: `src-tauri/tests/sync_retry_state.rs`

**Interfaces:**
- Consumes: Task 1 `Repository::prepare_sync_result` / `PendingSyncResult::commit` and `Repository::restore_sync_state`.
- Produces: `SyncManager::new()`, `SyncManager::cancel(&str)`, updated `sync_project(Uuid, &Repository, &ProviderRegistry, &dyn Clock, &SyncManager)`, Tauri `cancel_sync_project`.

- [ ] **Step 1: Add failing cancellation, mutual-exclusion, and idempotency tests**

Append to `src-tauri/tests/sync_cancellation.rs`. Use a Provider whose Future exposes entry and records Drop:

```rust
use async_trait::async_trait;
use octopus_lib::providers::{ProviderError, ProviderRegistry, ReleaseProvider};
use octopus_lib::sync::{sync_project, FixedClock, SyncManager, SyncProjectOutcome};
use std::future::pending;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use tokio::sync::Notify;

struct DropFlag(Arc<AtomicBool>);
impl Drop for DropFlag {
    fn drop(&mut self) { self.0.store(true, Ordering::SeqCst); }
}

struct BlockingProvider {
    calls: AtomicUsize,
    started: Notify,
    dropped: Arc<AtomicBool>,
}

impl BlockingProvider {
    fn new() -> Self {
        Self { calls: AtomicUsize::new(0), started: Notify::new(), dropped: Arc::new(AtomicBool::new(false)) }
    }
}

#[async_trait]
impl ReleaseProvider for BlockingProvider {
    async fn fetch_releases(&self, _owner: &str, _repo: &str) -> Result<FetchResult, ProviderError> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        let _drop_flag = DropFlag(self.dropped.clone());
        self.started.notify_one();
        pending::<()>().await;
        unreachable!()
    }
}

#[tokio::test]
async fn cancel_drops_the_provider_future_and_restores_a_first_sync_to_idle() {
    let (_dir, _path, repo) = file_repo().await;
    let group = repo.ensure_default_group().await.unwrap();
    let project = repo.add_or_move_project(&group.id, SourceKind::Github, "acme", "first").await.unwrap();
    let provider = Arc::new(BlockingProvider::new());
    let providers = ProviderRegistry::for_tests(provider.clone(), provider.clone());
    let manager = SyncManager::new();
    let clock = FixedClock::new("2026-07-17T03:00:00Z");

    let task = tokio::spawn({
        let repo = repo.clone();
        let providers = providers.clone();
        let manager = manager.clone();
        let project_id = project.id.parse().unwrap();
        async move { sync_project(project_id, &repo, &providers, &clock, &manager).await }
    });
    provider.started.notified().await;
    manager.cancel(&project.id).await.unwrap();

    assert_eq!(task.await.unwrap().unwrap(), SyncProjectOutcome::Cancelled);
    assert!(provider.dropped.load(Ordering::SeqCst));
    assert_eq!(repo.get_sync_state("project", &project.id).await.unwrap(), None);
    assert_eq!(repo.project_view(&project.id).await.unwrap().sync_status, "idle");
}

#[tokio::test]
async fn a_second_sync_for_the_same_project_reuses_the_active_job() {
    let (_dir, _path, repo) = file_repo().await;
    let group = repo.ensure_default_group().await.unwrap();
    let project = repo.add_or_move_project(&group.id, SourceKind::Github, "acme", "mutex").await.unwrap();
    let provider = Arc::new(BlockingProvider::new());
    let providers = ProviderRegistry::for_tests(provider.clone(), provider.clone());
    let manager = SyncManager::new();

    let first = tokio::spawn({
        let repo = repo.clone();
        let providers = providers.clone();
        let manager = manager.clone();
        let project_id = project.id.parse().unwrap();
        async move { sync_project(project_id, &repo, &providers, &FixedClock::new("2026-07-17T03:00:00Z"), &manager).await }
    });
    provider.started.notified().await;
    let second = sync_project(
        project.id.parse().unwrap(), &repo, &providers,
        &FixedClock::new("2026-07-17T03:00:00Z"), &manager,
    ).await.unwrap();
    assert_eq!(second, SyncProjectOutcome::AlreadyRunning);
    assert_eq!(provider.calls.load(Ordering::SeqCst), 1);

    manager.cancel(&project.id).await.unwrap();
    first.await.unwrap().unwrap();
    manager.cancel(&project.id).await.unwrap();
}
```

Add a third test that pre-populates every sync-state field and one Release, cancels a blocking sync, then asserts the post-cancel `SyncStateRecord`, Release count, asset count, and `latest_release_id` equal the pre-sync values. This test must use the exact `release()` fixture and full-record equality established in Task 1.

- [ ] **Step 2: Run cancellation tests and verify RED**

Run:

```bash
cargo test --manifest-path src-tauri/Cargo.toml --test sync_cancellation
```

Expected: compilation fails because `SyncManager`, `SyncProjectOutcome::{Cancelled,AlreadyRunning}` and the manager parameter do not exist.

- [ ] **Step 3: Add `tokio-util` and implement `SyncManager`**

Add to `[dependencies]` in `src-tauri/Cargo.toml`:

```toml
tokio-util = "0.7"
```

In `src-tauri/src/sync/mod.rs`, add the following manager types. `Completion` only reports cancellation-cleanup failures; normal Provider failure remains the sync result and does not make an idempotent cancel fail.

```rust
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use tokio::sync::{watch, Mutex};
use tokio_util::sync::CancellationToken;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SyncProjectOutcome {
    Completed { release_count: usize },
    Cancelled,
    AlreadyRunning,
}

#[derive(Debug, thiserror::Error)]
pub enum CancelSyncError {
    #[error("sync cancellation cleanup failed: {0}")]
    Cleanup(String),
}

#[derive(Clone, Debug)]
enum Completion {
    Pending,
    Finished(Result<(), String>),
}

#[derive(Clone)]
struct ActiveSync {
    id: u64,
    cancel: CancellationToken,
    completion: watch::Receiver<Completion>,
}

#[derive(Default)]
struct SyncManagerInner {
    next_id: AtomicU64,
    active: Mutex<HashMap<String, ActiveSync>>,
}

#[derive(Clone, Default)]
pub struct SyncManager {
    inner: Arc<SyncManagerInner>,
}

struct SyncRegistration {
    manager: SyncManager,
    project_id: String,
    id: u64,
    cancel: CancellationToken,
    completion: watch::Sender<Completion>,
}

impl SyncManager {
    pub fn new() -> Self { Self::default() }

    async fn register(&self, project_id: &str) -> Option<SyncRegistration> {
        let mut active = self.inner.active.lock().await;
        if active.contains_key(project_id) { return None; }
        let id = self.inner.next_id.fetch_add(1, Ordering::Relaxed);
        let cancel = CancellationToken::new();
        let (completion, receiver) = watch::channel(Completion::Pending);
        active.insert(project_id.to_owned(), ActiveSync { id, cancel: cancel.clone(), completion: receiver });
        Some(SyncRegistration {
            manager: self.clone(), project_id: project_id.to_owned(), id, cancel, completion,
        })
    }

    pub async fn cancel(&self, project_id: &str) -> Result<(), CancelSyncError> {
        let active = self.inner.active.lock().await.get(project_id).cloned();
        let Some(mut active) = active else { return Ok(()); };
        active.cancel.cancel();
        loop {
            let completion = active.completion.borrow().clone();
            match completion {
                Completion::Pending => {
                    if active.completion.changed().await.is_err() { return Ok(()); }
                }
                Completion::Finished(result) => return result.map_err(CancelSyncError::Cleanup),
            }
        }
    }
}

impl SyncRegistration {
    async fn finish(self, cancellation_cleanup: Result<(), String>) {
        let mut active = self.manager.inner.active.lock().await;
        if active.get(&self.project_id).is_some_and(|entry| entry.id == self.id) {
            active.remove(&self.project_id);
        }
        drop(active);
        self.completion.send_replace(Completion::Finished(cancellation_cleanup));
    }
}
```

- [ ] **Step 4: Make `sync_project` cancellation-safe**

Extend `SyncError` with an explicit restore variant:

```rust
#[error("cancellation restore: {0}")]
CancellationRestore(crate::db::repository::RepositoryError),
```

Change the public function signature and structure so registration cleanup always runs:

```rust
pub async fn sync_project(
    project_id: Uuid,
    repo: &Repository,
    providers: &ProviderRegistry,
    clock: &dyn Clock,
    manager: &SyncManager,
) -> Result<SyncProjectOutcome, SyncError> {
    let project_id = project_id.to_string();
    let Some(registration) = manager.register(&project_id).await else {
        return Ok(SyncProjectOutcome::AlreadyRunning);
    };
    let cancel = registration.cancel.clone();
    let outcome = run_registered_sync(&project_id, repo, providers, clock, cancel).await;
    let cleanup = match &outcome {
        Err(SyncError::CancellationRestore(error)) => Err(error.to_string()),
        _ => Ok(()),
    };
    registration.finish(cleanup).await;
    outcome
}
```

Implement `run_registered_sync` by retaining the existing Provider error classification and replacing the success write loop with Task 1’s transaction:

```rust
async fn run_registered_sync(
    project_id: &str,
    repo: &Repository,
    providers: &ProviderRegistry,
    clock: &dyn Clock,
    cancel: CancellationToken,
) -> Result<SyncProjectOutcome, SyncError> {
    let project = repo.get_project_record(project_id).await?;
    let previous = repo.get_sync_state("project", project_id).await?;
    let previous_attempts = previous.as_ref().map(|state| state.attempt_count).unwrap_or(0);
    repo.upsert_sync_state(
        "project", project_id, project.source.as_str(), "syncing", previous_attempts,
        None, None, None, None, None, None, None, None,
    ).await?;
    let provider = providers.provider(project.source);
    let operation = async {
        match provider.fetch_releases(&project.owner, &project.repo).await {
            Ok(result) => {
                let count = result.releases.len();
                repo.apply_sync_result(&project, &result, &clock.now()).await?;
                Ok(SyncProjectOutcome::Completed { release_count: count })
            }
            Err(error) => {
                let attempt = previous_attempts + 1;
                let (status, kind, message, next_retry) = match &error {
                    ProviderError::NotFound => ("failed", "not_found", "项目不存在".to_owned(), None),
                    ProviderError::Forbidden { message } => ("blocked", "forbidden", message.clone(), None),
                    ProviderError::Transient { message, retry_after_seconds } => {
                        if attempt >= 3 {
                            ("failed", "transient", message.clone(), None)
                        } else {
                            let seconds = retry_after_seconds.unwrap_or(60 * 2_i64.pow((attempt - 1) as u32));
                            ("retrying", "transient", message.clone(), Some(add_seconds(&clock.now(), seconds)))
                        }
                    }
                    ProviderError::Http { status, message } => ("failed", "http", format!("http {status}: {message}"), None),
                    ProviderError::Normalization(message) => ("failed", "normalization", message.clone(), None),
                };
                repo.upsert_sync_state(
                    "project", project_id, project.source.as_str(), status, attempt,
                    None, Some(&clock.now()), next_retry.as_deref(), Some(kind), Some(&message),
                    None, None, None,
                ).await?;
                Err(SyncError::Provider(error))
            }
        }
    };
    tokio::select! {
        biased;
        _ = cancel.cancelled() => {
            repo.restore_sync_state("project", project_id, previous.as_ref())
                .await.map_err(SyncError::CancellationRestore)?;
            Ok(SyncProjectOutcome::Cancelled)
        }
        result = operation => result,
    }
}
```

- [ ] **Step 5: Wire the Tauri command**

Add `sync_manager: SyncManager` to `AppState`, initialize it with `SyncManager::new()` in `run()`, and pass it to the updated `sync::sync_project` call.

Add this command beside `sync_project`:

```rust
#[tauri::command]
async fn cancel_sync_project(
    project_id: String,
    state: tauri::State<'_, AppState>,
) -> Result<ProjectView, CommandError> {
    let _: uuid::Uuid = project_id.parse()
        .map_err(|_| CommandError::new("invalid_project_id", "项目 ID 无效"))?;
    state.sync_manager.cancel(&project_id).await
        .map_err(|error| CommandError::new("cancel_sync_failed", error.to_string()))?;
    state.repo.project_view(&project_id).await.map_err(Into::into)
}
```

Register `cancel_sync_project` immediately after `sync_project` in `tauri::generate_handler!`.

- [ ] **Step 6: Migrate existing sync tests**

In `src-tauri/tests/sync_retry_state.rs`, create `let manager = SyncManager::new();` per test and pass `&manager` as the final argument to every `sync_project` call. Do not alter existing assertions for success, retries, failure, or retained last-success time.

- [ ] **Step 7: Run focused Rust tests and verify GREEN**

Run:

```bash
cargo test --manifest-path src-tauri/Cargo.toml --test sync_cancellation
cargo test --manifest-path src-tauri/Cargo.toml --test sync_retry_state
cargo test --manifest-path src-tauri/Cargo.toml --test repository_persistence
```

Expected: all pass. The blocking Provider’s Drop flag is true after cancellation, same-project call count remains one, and the existing retry tests retain their prior values.

- [ ] **Step 8: Commit backend cancellation**

```bash
git add src-tauri/Cargo.toml src-tauri/Cargo.lock src-tauri/src/sync/mod.rs src-tauri/src/lib.rs src-tauri/tests/sync_cancellation.rs src-tauri/tests/sync_retry_state.rs
git commit -m "功能：支持取消仓库同步任务"
```

---

### Task 3: Frontend command boundary and bilingual copy

**Files:**
- Modify: `src/lib/commands.ts:50-57`
- Modify: `src/lib/commands.test.ts`
- Modify: `src/i18n/messages.ts:68-74,300-307,538-545`
- Modify: `src/i18n/messages.test.ts`

**Interfaces:**
- Consumes: Task 2 Tauri command `cancel_sync_project(project_id) -> ProjectView`.
- Produces: `cancelSyncProject(projectId): Promise<ProjectView>` and typed `MessageDictionary` cancellation strings for Task 4.

- [ ] **Step 1: Write failing command and copy tests**

Add `cancelSyncProject` to the import list in `src/lib/commands.test.ts`, then add:

```typescript
describe('repository sync commands', () => {
  it('invokes the dedicated project sync cancellation command', async () => {
    await cancelSyncProject('project-7');

    expect(invokeMock).toHaveBeenCalledOnce();
    expect(invokeMock).toHaveBeenCalledWith('cancel_sync_project', { projectId: 'project-7' });
  });
});
```

Add to `src/i18n/messages.test.ts`:

```typescript
it('provides approved bilingual repository sync cancellation copy', () => {
  expect(messages['zh-CN']).toMatchObject({
    cancelSync: '取消同步',
    cancelingSync: '正在取消同步…',
    cancelSyncTitle: '确认取消同步？',
    cancelSyncDescription: '将停止本次同步，已有版本数据和上次同步时间不会改变。',
    cancelSyncFailed: '取消同步失败，请重试。',
    continueSync: '继续同步',
  });
  expect(messages.en).toMatchObject({
    cancelSync: 'Cancel sync',
    cancelingSync: 'Canceling sync…',
    cancelSyncTitle: 'Cancel this sync?',
    cancelSyncDescription: 'This sync will stop. Existing releases and the last synced time will not change.',
    cancelSyncFailed: 'Could not cancel sync. Try again.',
    continueSync: 'Continue syncing',
  });
});
```

- [ ] **Step 2: Run focused frontend tests and verify RED**

Run:

```bash
npm test -- src/lib/commands.test.ts src/i18n/messages.test.ts
```

Expected: compilation fails because the command function and six typed messages do not exist.

- [ ] **Step 3: Implement the command wrapper and messages**

Add to `src/lib/commands.ts` beside `syncProject`:

```typescript
export function cancelSyncProject(projectId: string): Promise<ProjectView> {
  return invoke('cancel_sync_project', { projectId });
}
```

Add these properties to `MessageDictionary`:

```typescript
cancelSync: string;
cancelingSync: string;
cancelSyncTitle: string;
cancelSyncDescription: string;
cancelSyncFailed: string;
continueSync: string;
```

Add the exact Chinese and English values asserted in Step 1 to the corresponding dictionaries beside `syncNow`.

- [ ] **Step 4: Run focused frontend tests and verify GREEN**

Run:

```bash
npm test -- src/lib/commands.test.ts src/i18n/messages.test.ts
```

Expected: both test files pass and the existing dictionary-key parity assertion remains green.

- [ ] **Step 5: Commit the command boundary and copy**

```bash
git add src/lib/commands.ts src/lib/commands.test.ts src/i18n/messages.ts src/i18n/messages.test.ts
git commit -m "功能：增加同步取消命令与双语文案"
```

---

### Task 4: Confirmed cancellation UI and shared initial-sync flow

**Files:**
- Modify: `src/features/releases/ContentPage.tsx:1-31,92-108`
- Modify: `src/app/App.tsx:55-70,77-84,96-97`
- Modify: `src/app/App.test.tsx:417-512`

**Interfaces:**
- Consumes: Task 3 `cancelSyncProject`, `cancelSync*` messages; existing React Query project sync mutation.
- Produces: `ContentPage` props `canceling: boolean` and `onCancel(): Promise<void>`; one shared synchronization path for manual and post-add sync.

- [ ] **Step 1: Replace the old disabled-sync test with failing confirmation behavior tests**

In `src/app/App.test.tsx`, replace `disables and relabels manual sync until the request settles` with tests that prove no command runs before confirmation and that the selected project ID is used:

```tsx
it('requires confirmation before canceling the current project sync', async () => {
  const syncRequest = (Promise as PromiseWithResolversConstructor).withResolvers<ProjectView>();
  vi.spyOn(commands, 'syncProject').mockReturnValueOnce(syncRequest.promise);
  const cancelSync = vi.spyOn(commands, 'cancelSyncProject').mockResolvedValue({
    id: 'github', groupId: 'desktop', source: 'github', owner: 'cli', repo: 'cli',
    displayName: 'cli/cli', repoUrl: 'https://github.com/cli/cli', syncStatus: 'ready',
    syncMessage: null, lastSuccessAt: '2026-06-30T08:15:00Z', latestReleaseId: 'gh-rel',
  });
  renderApp();
  const user = userEvent.setup();

  await user.click(await screen.findByRole('button', { name: '立即同步' }));
  await user.click(await screen.findByRole('button', { name: '取消同步' }));
  expect(cancelSync).not.toHaveBeenCalled();
  expect(screen.getByText('将停止本次同步，已有版本数据和上次同步时间不会改变。')).toBeInTheDocument();

  await user.click(screen.getByRole('button', { name: '继续同步' }));
  expect(cancelSync).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: '取消同步' }));
  const dialog = await screen.findByRole('dialog', { name: '确认取消同步？' });
  await user.click(within(dialog).getByRole('button', { name: '取消同步' }));
  await waitFor(() => expect(cancelSync).toHaveBeenCalledWith('github'));

  syncRequest.resolve({
    id: 'github', groupId: 'desktop', source: 'github', owner: 'cli', repo: 'cli',
    displayName: 'cli/cli', repoUrl: 'https://github.com/cli/cli', syncStatus: 'ready',
    syncMessage: null, lastSuccessAt: '2026-06-30T08:15:00Z', latestReleaseId: 'gh-rel',
  });
});
```

Add a second test with `cancelSyncProject` returning a deferred Promise. Assert the visible control reads `正在取消同步…`, is disabled while pending, and returns to `取消同步` after rejection while the page displays `取消同步失败，请重试。`.

Update the existing per-project pending test: replace each `同步中` disabled-button assertion with an enabled `取消同步` assertion, switch projects exactly as before, and keep the assertion that two different project IDs may have independent pending sync requests.

- [ ] **Step 2: Add a failing first-auto-sync integration test**

Add an App test that opens the sidebar’s add-project action, submits owner/repo, and proves the modal closes before the sync Promise settles:

```tsx
it('closes a successful add dialog and starts its first sync through the shared project mutation', async () => {
  const created: ProjectView = {
    id: 'new-project', groupId: 'desktop', source: 'github', owner: 'acme', repo: 'new-repo',
    displayName: 'acme/new-repo', repoUrl: 'https://github.com/acme/new-repo', syncStatus: 'idle',
    syncMessage: null, lastSuccessAt: null, latestReleaseId: null,
  };
  vi.spyOn(commands, 'addProject').mockResolvedValue(created);
  const firstSync = (Promise as PromiseWithResolversConstructor).withResolvers<ProjectView>();
  const syncProject = vi.spyOn(commands, 'syncProject').mockReturnValueOnce(firstSync.promise);
  renderApp();
  const user = userEvent.setup();

  await user.click(await screen.findByRole('button', { name: '添加项目' }));
  await user.type(screen.getByLabelText('Owner'), 'acme');
  await user.type(screen.getByLabelText('Repo'), 'new-repo');
  await user.click(screen.getByRole('button', { name: '添加并同步' }));

  await waitFor(() => expect(screen.queryByRole('dialog', { name: '添加项目' })).not.toBeInTheDocument());
  expect(syncProject).toHaveBeenCalledWith('new-project');
  expect(await screen.findByText('acme/new-repo')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '取消同步' })).toBeEnabled();

  firstSync.resolve({ ...created, syncStatus: 'ready', lastSuccessAt: '2026-07-17T04:00:00Z' });
});
```

The implementation must seed the `groups` cache synchronously on add success so this test does not depend on a refetch racing the first-sync mutation.

- [ ] **Step 3: Run App tests and verify RED**

Run:

```bash
npm test -- src/app/App.test.tsx
```

Expected: old UI still shows disabled `同步中`, no confirmation dialog is rendered, and adding waits for the combined add-and-sync mutation.

- [ ] **Step 4: Implement the confirmation UI in `ContentPage`**

Change the Ant Design import to include `Modal`, extend props, and render both context holders:

```tsx
import { message, Modal } from 'antd';

type Props = {
  project: ProjectView | null;
  releases: ReleaseView[];
  selectedReleaseId: string | null;
  syncing: boolean;
  canceling: boolean;
  onSelectRelease(release: ReleaseView): void;
  onRetry(): void;
  onCancel(): Promise<void>;
};
```

Inside `ContentPage`, create `const [modalApi, modalContextHolder] = Modal.useModal();` and this handler:

```tsx
const confirmCancelSync = () => {
  modalApi.confirm({
    title: t.cancelSyncTitle,
    content: t.cancelSyncDescription,
    okText: t.cancelSync,
    cancelText: t.continueSync,
    okButtonProps: { danger: true },
    onOk: async () => {
      try {
        await onCancel();
      } catch {
        messageApi.error(t.cancelSyncFailed);
      }
    },
  });
};
```

Render `{modalContextHolder}` beside `{messageContextHolder}`. Replace the toolbar button with:

```tsx
<button
  type="button"
  disabled={canceling}
  onClick={syncing ? confirmCancelSync : onRetry}
>
  {syncing ? (canceling ? t.cancelingSync : t.cancelSync) : t.syncNow}
</button>
```

- [ ] **Step 5: Wire exact-project mutations and shared first sync in `App.tsx`**

Declare `syncMutation` before `addMutation`. Its completion must invalidate by mutation variable rather than `selectedProject` captured in a closure:

```tsx
const syncMutation = useMutation({
  mutationKey: syncProjectMutationKey,
  mutationFn: (projectId: string) => commands.syncProject(projectId),
  onSettled: async (_data, _error, projectId) => {
    await qc.invalidateQueries({ queryKey: ['groups'] });
    await qc.invalidateQueries({ queryKey: ['releases', projectId] });
  },
});
```

Add a cancel mutation and selected-project counter:

```tsx
const cancelSyncMutationKey = ['cancel-sync-project'] as const;
const cancelSyncMutation = useMutation({
  mutationKey: cancelSyncMutationKey,
  mutationFn: (projectId: string) => commands.cancelSyncProject(projectId),
  onSettled: async (_data, _error, projectId) => {
    await qc.invalidateQueries({ queryKey: ['groups'] });
    await qc.invalidateQueries({ queryKey: ['releases', projectId] });
  },
});
const selectedProjectIsCanceling = useIsMutating({
  mutationKey: cancelSyncMutationKey,
  predicate: (mutation) => mutation.state.variables === selectedProject?.id,
}) > 0;
```

Change `addMutation` so its mutation function only creates the project. In `onSuccess`, synchronously remove the project from every cached group, insert it into its target group, select it, start the shared sync mutation, then request a canonical refetch:

```tsx
const addMutation = useMutation({
  mutationFn: (input: { groupId: string; source: SourceKind; owner: string; repo: string }) =>
    commands.addProject(input.groupId, input.source, input.owner, input.repo),
  onSuccess: (project) => {
    qc.setQueryData<GroupView[]>(['groups'], (current) => current?.map((group) => ({
      ...group,
      projects: group.id === project.groupId
        ? [...group.projects.filter((item) => item.id !== project.id), project]
        : group.projects.filter((item) => item.id !== project.id),
    })));
    ui.setProject(project.id);
    syncMutation.mutate(project.id);
    void qc.invalidateQueries({ queryKey: ['groups'] });
  },
});
```

Import `GroupView` in the existing type import. Pass the new props to `ContentPage`:

```tsx
canceling={selectedProjectIsCanceling}
onCancel={() => selectedProject
  ? cancelSyncMutation.mutateAsync(selectedProject.id).then(() => undefined)
  : Promise.resolve()}
```

Keep `onRetry` calling `syncMutation.mutate(selectedProject.id)`.

- [ ] **Step 6: Run App tests and verify GREEN**

Run:

```bash
npm test -- src/app/App.test.tsx
npm test -- src/features/projects/AddProjectDialog.test.tsx src/i18n/messages.test.ts src/lib/commands.test.ts
```

Expected: confirmation, failure feedback, independent per-project state, and first auto-sync tests pass; existing add-dialog and localization behavior remains green.

- [ ] **Step 7: Verify the touched frontend and backend contracts together**

Run:

```bash
npm run build
cargo test --manifest-path src-tauri/Cargo.toml --test sync_cancellation --test sync_retry_state --test repository_persistence
```

Expected: TypeScript/Vite build succeeds and all three Rust integration-test binaries pass without warnings or failures.

- [ ] **Step 8: Commit the end-to-end UI behavior**

```bash
git add src/features/releases/ContentPage.tsx src/app/App.tsx src/app/App.test.tsx
git commit -m "功能：增加仓库同步取消交互"
```
