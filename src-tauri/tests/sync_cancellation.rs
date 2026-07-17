use async_trait::async_trait;
use octopus_lib::db::repository::Repository;
use octopus_lib::providers::{
    CanonicalAsset, CanonicalRelease, FetchResult, ProviderError, ProviderRegistry,
    ReleaseProvider, SourceKind,
};
use octopus_lib::sync::{sync_project, FixedClock, SyncManager, SyncProjectOutcome};
use sqlx::sqlite::SqliteConnectOptions;
use sqlx::SqlitePool;
use std::future::pending;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use tempfile::TempDir;
use tokio::sync::Notify;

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
        source_url: Some(format!(
            "https://github.com/acme/octopus/releases/tag/{tag}"
        )),
        author_name: Some("acme".into()),
        is_draft: false,
        is_prerelease: false,
        metadata_json: "{}".into(),
        assets: vec![CanonicalAsset {
            external_id: format!("{tag}-asset"),
            name: format!("{tag}.zip"),
            download_url: format!("https://example.test/{tag}.zip"),
            content_type: Some("application/zip".into()),
            size_bytes: Some(1024),
            download_count: Some(7),
        }],
    }
}

#[tokio::test]
async fn restore_sync_state_reinstates_every_column_and_deletes_a_new_state() {
    let repo = Repository::new_in_memory().await.unwrap();
    let group = repo.ensure_default_group().await.unwrap();
    let project = repo
        .add_or_move_project(&group.id, SourceKind::Github, "acme", "octopus")
        .await
        .unwrap();

    repo.upsert_sync_state(
        "project",
        &project.id,
        "github",
        "retrying",
        2,
        Some("2026-07-16T00:00:00Z"),
        Some("2026-07-17T01:00:00Z"),
        Some("2026-07-17T01:02:00Z"),
        Some("transient"),
        Some("network"),
        Some("etag-before"),
        Some("modified-before"),
        Some(503),
    )
    .await
    .unwrap();
    let before = repo
        .get_sync_state("project", &project.id)
        .await
        .unwrap()
        .unwrap();

    repo.upsert_sync_state(
        "project",
        &project.id,
        "github",
        "syncing",
        2,
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    repo.restore_sync_state("project", &project.id, Some(&before))
        .await
        .unwrap();
    assert_eq!(
        repo.get_sync_state("project", &project.id).await.unwrap(),
        Some(before)
    );

    let fresh = repo
        .add_or_move_project(&group.id, SourceKind::Github, "acme", "fresh")
        .await
        .unwrap();
    repo.upsert_sync_state(
        "project", &fresh.id, "github", "syncing", 0, None, None, None, None, None, None, None,
        None,
    )
    .await
    .unwrap();
    repo.restore_sync_state("project", &fresh.id, None)
        .await
        .unwrap();
    assert_eq!(
        repo.get_sync_state("project", &fresh.id).await.unwrap(),
        None
    );
}

#[tokio::test]
async fn apply_sync_result_rolls_back_the_whole_batch_when_a_later_release_fails() {
    let (_dir, path, repo) = file_repo().await;
    let group = repo.ensure_default_group().await.unwrap();
    let project_view = repo
        .add_or_move_project(&group.id, SourceKind::Github, "acme", "octopus")
        .await
        .unwrap();
    let project = repo.get_project_record(&project_view.id).await.unwrap();

    let options = SqliteConnectOptions::new().filename(&path);
    let test_pool = SqlitePool::connect_with(options).await.unwrap();
    sqlx::query(
        "CREATE TRIGGER reject_v2 BEFORE INSERT ON releases \
         WHEN NEW.tag_name='v2.0.0' BEGIN SELECT RAISE(ABORT, 'forced second release failure'); END",
    )
    .execute(&test_pool)
    .await
    .unwrap();

    let result = FetchResult {
        releases: vec![release("v1.0.0"), release("v2.0.0")],
        etag: Some("etag-new".into()),
        last_modified: None,
        http_status: 200,
    };
    assert!(repo
        .apply_sync_result(&project, &result, "2026-07-17T02:00:00Z")
        .await
        .is_err());
    assert_eq!(
        repo.count_releases_for_project(&project.id).await.unwrap(),
        0
    );
    assert_eq!(
        repo.project_view(&project.id)
            .await
            .unwrap()
            .latest_release_id,
        None
    );
    assert_eq!(
        repo.get_sync_state("project", &project.id).await.unwrap(),
        None
    );
}

struct DropCounter(Arc<AtomicUsize>);

impl Drop for DropCounter {
    fn drop(&mut self) {
        self.0.fetch_add(1, Ordering::SeqCst);
    }
}

struct BlockingProvider {
    calls: AtomicUsize,
    started: Notify,
    dropped: Arc<AtomicUsize>,
}

impl BlockingProvider {
    fn new() -> Self {
        Self {
            calls: AtomicUsize::new(0),
            started: Notify::new(),
            dropped: Arc::new(AtomicUsize::new(0)),
        }
    }
}

#[async_trait]
impl ReleaseProvider for BlockingProvider {
    async fn fetch_releases(
        &self,
        _owner: &str,
        _repo: &str,
    ) -> Result<FetchResult, ProviderError> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        let _drop_counter = DropCounter(self.dropped.clone());
        self.started.notify_one();
        pending::<()>().await;
        unreachable!()
    }
}

#[tokio::test]
async fn cancel_drops_the_provider_future_and_restores_a_first_sync_to_idle() {
    let (_dir, _path, repo) = file_repo().await;
    let group = repo.ensure_default_group().await.unwrap();
    let project = repo
        .add_or_move_project(&group.id, SourceKind::Github, "acme", "first")
        .await
        .unwrap();
    let provider = Arc::new(BlockingProvider::new());
    let providers = ProviderRegistry::for_tests(provider.clone(), provider.clone());
    let manager = SyncManager::new();

    let task = tokio::spawn({
        let repo = repo.clone();
        let providers = providers.clone();
        let manager = manager.clone();
        let project_id = project.id.parse().unwrap();
        async move {
            sync_project(
                project_id,
                &repo,
                &providers,
                &FixedClock::new("2026-07-17T03:00:00Z"),
                &manager,
            )
            .await
        }
    });
    provider.started.notified().await;
    manager.cancel(&project.id).await.unwrap();

    assert_eq!(task.await.unwrap().unwrap(), SyncProjectOutcome::Cancelled);
    assert_eq!(provider.dropped.load(Ordering::SeqCst), 1);
    assert_eq!(
        repo.get_sync_state("project", &project.id).await.unwrap(),
        None
    );
    assert_eq!(
        repo.project_view(&project.id).await.unwrap().sync_status,
        "idle"
    );
}

#[tokio::test]
async fn a_second_sync_for_the_same_project_reuses_the_active_job() {
    let (_dir, _path, repo) = file_repo().await;
    let group = repo.ensure_default_group().await.unwrap();
    let project = repo
        .add_or_move_project(&group.id, SourceKind::Github, "acme", "mutex")
        .await
        .unwrap();
    let provider = Arc::new(BlockingProvider::new());
    let providers = ProviderRegistry::for_tests(provider.clone(), provider.clone());
    let manager = SyncManager::new();

    let first = tokio::spawn({
        let repo = repo.clone();
        let providers = providers.clone();
        let manager = manager.clone();
        let project_id = project.id.parse().unwrap();
        async move {
            sync_project(
                project_id,
                &repo,
                &providers,
                &FixedClock::new("2026-07-17T03:00:00Z"),
                &manager,
            )
            .await
        }
    });
    provider.started.notified().await;
    let second = sync_project(
        project.id.parse().unwrap(),
        &repo,
        &providers,
        &FixedClock::new("2026-07-17T03:00:00Z"),
        &manager,
    )
    .await
    .unwrap();

    assert_eq!(second, SyncProjectOutcome::AlreadyRunning);
    assert_eq!(provider.calls.load(Ordering::SeqCst), 1);
    manager.cancel(&project.id).await.unwrap();
    assert_eq!(first.await.unwrap().unwrap(), SyncProjectOutcome::Cancelled);
    manager.cancel(&project.id).await.unwrap();
}

#[tokio::test]
async fn cancel_restores_existing_state_release_assets_and_latest_pointer() {
    let (_dir, _path, repo) = file_repo().await;
    let group = repo.ensure_default_group().await.unwrap();
    let project = repo
        .add_or_move_project(&group.id, SourceKind::Github, "acme", "existing")
        .await
        .unwrap();
    repo.upsert_release_with_assets(&project.id, &release("v0.9.0"))
        .await
        .unwrap();
    repo.upsert_sync_state(
        "project",
        &project.id,
        "github",
        "retrying",
        2,
        Some("2026-07-16T00:00:00Z"),
        Some("2026-07-17T01:00:00Z"),
        Some("2026-07-17T01:02:00Z"),
        Some("transient"),
        Some("network"),
        Some("etag-before"),
        Some("modified-before"),
        Some(503),
    )
    .await
    .unwrap();
    let state_before = repo
        .get_sync_state("project", &project.id)
        .await
        .unwrap()
        .unwrap();
    let release_count = repo.count_releases_for_project(&project.id).await.unwrap();
    let asset_count = repo.count_assets_for_project(&project.id).await.unwrap();
    let latest_release_id = repo
        .project_view(&project.id)
        .await
        .unwrap()
        .latest_release_id;
    let provider = Arc::new(BlockingProvider::new());
    let providers = ProviderRegistry::for_tests(provider.clone(), provider.clone());
    let manager = SyncManager::new();

    let task = tokio::spawn({
        let repo = repo.clone();
        let providers = providers.clone();
        let manager = manager.clone();
        let project_id = project.id.parse().unwrap();
        async move {
            sync_project(
                project_id,
                &repo,
                &providers,
                &FixedClock::new("2026-07-17T03:00:00Z"),
                &manager,
            )
            .await
        }
    });
    provider.started.notified().await;
    manager.cancel(&project.id).await.unwrap();
    assert_eq!(task.await.unwrap().unwrap(), SyncProjectOutcome::Cancelled);

    assert_eq!(
        repo.get_sync_state("project", &project.id).await.unwrap(),
        Some(state_before)
    );
    assert_eq!(
        repo.count_releases_for_project(&project.id).await.unwrap(),
        release_count
    );
    assert_eq!(
        repo.count_assets_for_project(&project.id).await.unwrap(),
        asset_count
    );
    assert_eq!(
        repo.project_view(&project.id)
            .await
            .unwrap()
            .latest_release_id,
        latest_release_id
    );
}

#[tokio::test]
async fn different_projects_can_sync_concurrently() {
    let (_dir, _path, repo) = file_repo().await;
    let group = repo.ensure_default_group().await.unwrap();
    let first_project = repo
        .add_or_move_project(&group.id, SourceKind::Github, "acme", "one")
        .await
        .unwrap();
    let second_project = repo
        .add_or_move_project(&group.id, SourceKind::Github, "acme", "two")
        .await
        .unwrap();
    let provider = Arc::new(BlockingProvider::new());
    let providers = ProviderRegistry::for_tests(provider.clone(), provider.clone());
    let manager = SyncManager::new();

    let spawn_sync = |project_id: String| {
        let repo = repo.clone();
        let providers = providers.clone();
        let manager = manager.clone();
        tokio::spawn(async move {
            sync_project(
                project_id.parse().unwrap(),
                &repo,
                &providers,
                &FixedClock::new("2026-07-17T03:00:00Z"),
                &manager,
            )
            .await
        })
    };
    let first = spawn_sync(first_project.id.clone());
    provider.started.notified().await;
    let second = spawn_sync(second_project.id.clone());
    provider.started.notified().await;

    assert_eq!(provider.calls.load(Ordering::SeqCst), 2);
    manager.cancel(&first_project.id).await.unwrap();
    manager.cancel(&second_project.id).await.unwrap();
    assert_eq!(first.await.unwrap().unwrap(), SyncProjectOutcome::Cancelled);
    assert_eq!(
        second.await.unwrap().unwrap(),
        SyncProjectOutcome::Cancelled
    );
}

struct ReturningProvider {
    started: Notify,
    release_count: usize,
}

#[async_trait]
impl ReleaseProvider for ReturningProvider {
    async fn fetch_releases(
        &self,
        _owner: &str,
        _repo: &str,
    ) -> Result<FetchResult, ProviderError> {
        self.started.notify_one();
        Ok(FetchResult {
            releases: (0..self.release_count)
                .map(|index| release(&format!("v{index}.0.0")))
                .collect(),
            etag: Some("etag-after".into()),
            last_modified: None,
            http_status: 200,
        })
    }
}

#[tokio::test]
async fn cancel_after_the_provider_result_rolls_back_the_uncommitted_batch() {
    let (_dir, _path, repo) = file_repo().await;
    let group = repo.ensure_default_group().await.unwrap();
    let project = repo
        .add_or_move_project(&group.id, SourceKind::Github, "acme", "completed")
        .await
        .unwrap();
    let provider = Arc::new(ReturningProvider {
        started: Notify::new(),
        release_count: 64,
    });
    let providers = ProviderRegistry::for_tests(provider.clone(), provider.clone());
    let manager = SyncManager::new();
    let task = tokio::spawn({
        let repo = repo.clone();
        let providers = providers.clone();
        let manager = manager.clone();
        let project_id = project.id.parse().unwrap();
        async move {
            sync_project(
                project_id,
                &repo,
                &providers,
                &FixedClock::new("2026-07-17T05:00:00Z"),
                &manager,
            )
            .await
        }
    });

    provider.started.notified().await;
    manager.cancel(&project.id).await.unwrap();

    assert_eq!(task.await.unwrap().unwrap(), SyncProjectOutcome::Cancelled);
    assert_eq!(
        repo.count_releases_for_project(&project.id).await.unwrap(),
        0
    );
    assert_eq!(
        repo.get_sync_state("project", &project.id).await.unwrap(),
        None
    );
}

#[tokio::test]
async fn a_failed_cancellation_restore_can_be_retried() {
    let (_dir, path, repo) = file_repo().await;
    let group = repo.ensure_default_group().await.unwrap();
    let project = repo
        .add_or_move_project(&group.id, SourceKind::Github, "acme", "retry-cleanup")
        .await
        .unwrap();
    let provider = Arc::new(BlockingProvider::new());
    let providers = ProviderRegistry::for_tests(provider.clone(), provider.clone());
    let manager = SyncManager::new();
    let task = tokio::spawn({
        let repo = repo.clone();
        let providers = providers.clone();
        let manager = manager.clone();
        let project_id = project.id.parse().unwrap();
        async move {
            sync_project(
                project_id,
                &repo,
                &providers,
                &FixedClock::new("2026-07-17T05:00:00Z"),
                &manager,
            )
            .await
        }
    });
    provider.started.notified().await;

    let test_pool = SqlitePool::connect_with(SqliteConnectOptions::new().filename(&path))
        .await
        .unwrap();
    sqlx::query(&format!(
        "CREATE TRIGGER reject_sync_restore BEFORE DELETE ON sync_state \
         WHEN OLD.entity_id='{}' BEGIN SELECT RAISE(ABORT, 'forced restore failure'); END",
        project.id
    ))
    .execute(&test_pool)
    .await
    .unwrap();

    assert!(manager.cancel(&project.id).await.is_err());
    assert!(
        !task.is_finished(),
        "sync must remain active while cleanup is retryable"
    );
    sqlx::query("DROP TRIGGER reject_sync_restore")
        .execute(&test_pool)
        .await
        .unwrap();
    manager.cancel(&project.id).await.unwrap();

    assert!(task.await.unwrap().is_err());
    assert_eq!(
        repo.get_sync_state("project", &project.id).await.unwrap(),
        None
    );
}

#[tokio::test]
async fn cancel_returns_only_after_the_registration_is_removed() {
    let (_dir, _path, repo) = file_repo().await;
    let group = repo.ensure_default_group().await.unwrap();
    let project = repo
        .add_or_move_project(&group.id, SourceKind::Github, "acme", "restart")
        .await
        .unwrap();
    let provider = Arc::new(BlockingProvider::new());
    let providers = ProviderRegistry::for_tests(provider.clone(), provider.clone());
    let manager = SyncManager::new();
    let spawn_sync = || {
        let repo = repo.clone();
        let providers = providers.clone();
        let manager = manager.clone();
        let project_id = project.id.parse().unwrap();
        tokio::spawn(async move {
            sync_project(
                project_id,
                &repo,
                &providers,
                &FixedClock::new("2026-07-17T06:00:00Z"),
                &manager,
            )
            .await
        })
    };

    let first = spawn_sync();
    provider.started.notified().await;
    manager.cancel(&project.id).await.unwrap();

    let second = spawn_sync();
    tokio::time::timeout(
        std::time::Duration::from_secs(1),
        provider.started.notified(),
    )
    .await
    .expect("a new sync should register immediately after cancellation resolves");
    assert_eq!(provider.calls.load(Ordering::SeqCst), 2);

    manager.cancel(&project.id).await.unwrap();
    assert_eq!(first.await.unwrap().unwrap(), SyncProjectOutcome::Cancelled);
    assert_eq!(
        second.await.unwrap().unwrap(),
        SyncProjectOutcome::Cancelled
    );
}
