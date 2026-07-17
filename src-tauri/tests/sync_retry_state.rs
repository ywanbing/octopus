use async_trait::async_trait;
use octopus_lib::db::repository::Repository;
use octopus_lib::providers::{FetchResult, ProviderError, ProviderRegistry, SourceKind};
use octopus_lib::sync::{sync_project, Clock, FixedClock, SyncManager};
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Arc,
};

#[tokio::test]
async fn successful_sync_resets_attempts_and_sets_success_cursor() {
    let repo = setup_repo().await;
    let project = repo.add_or_move_project(&repo.ensure_default_group().await.unwrap().id, SourceKind::Github, "cli", "cli").await.unwrap();
    let providers = ProviderRegistry::for_tests(Arc::new(OkProvider), Arc::new(OkProvider));
    let clock = FixedClock::new("2026-07-01T00:00:00Z");
    let manager = SyncManager::new();

    sync_project(project.id.parse().unwrap(), &repo, &providers, &clock, &manager).await.unwrap();

    let state = repo.get_sync_state("project", &project.id).await.unwrap().unwrap();
    assert_eq!(state.status, "ready");
    assert_eq!(state.attempt_count, 0);
    assert_eq!(state.last_success_at.as_deref(), Some("2026-07-01T00:00:00Z"));
}

#[tokio::test]
async fn transient_failures_retry_then_fail_without_deleting_old_releases() {
    let repo = setup_repo().await;
    let project = repo.add_or_move_project(&repo.ensure_default_group().await.unwrap().id, SourceKind::Github, "cli", "cli").await.unwrap();
    let providers = ProviderRegistry::for_tests(Arc::new(TransientProvider), Arc::new(TransientProvider));
    let clock = FixedClock::new("2026-07-01T00:00:00Z");
    let manager = SyncManager::new();

    let first = sync_project(project.id.parse().unwrap(), &repo, &providers, &clock, &manager).await;
    assert!(first.is_err());
    let state = repo.get_sync_state("project", &project.id).await.unwrap().unwrap();
    assert_eq!(state.status, "retrying");
    assert_eq!(state.attempt_count, 1);
    assert_eq!(state.next_retry_at.as_deref(), Some("2026-07-01T00:01:00Z"));

    repo.set_sync_attempts("project", &project.id, 2, Some("2026-06-30T00:00:00Z")).await.unwrap();
    let third = sync_project(project.id.parse().unwrap(), &repo, &providers, &clock, &manager).await;
    assert!(third.is_err());
    let failed = repo.get_sync_state("project", &project.id).await.unwrap().unwrap();
    assert_eq!(failed.status, "failed");
    assert_eq!(failed.attempt_count, 3);
    assert_eq!(failed.last_success_at.as_deref(), Some("2026-06-30T00:00:00Z"));
}

#[tokio::test]
async fn project_view_exposes_last_success_and_retains_it_after_failure() {
    let repo = setup_repo().await;
    let project = repo
        .add_or_move_project(
            &repo.ensure_default_group().await.unwrap().id,
            SourceKind::Github,
            "cli",
            "cli",
        )
        .await
        .unwrap();
    assert_eq!(repo.project_view(&project.id).await.unwrap().last_success_at, None);

    let provider = Arc::new(SuccessThenTransientProvider::default());
    let providers = ProviderRegistry::for_tests(provider.clone(), provider);
    let clock = FixedClock::new("2026-07-01T08:15:00Z");
    let manager = SyncManager::new();

    sync_project(project.id.parse().unwrap(), &repo, &providers, &clock, &manager)
        .await
        .unwrap();
    assert_eq!(
        repo.project_view(&project.id).await.unwrap().last_success_at.as_deref(),
        Some("2026-07-01T08:15:00Z")
    );

    assert!(sync_project(project.id.parse().unwrap(), &repo, &providers, &clock, &manager)
        .await
        .is_err());
    assert_eq!(
        repo.project_view(&project.id).await.unwrap().last_success_at.as_deref(),
        Some("2026-07-01T08:15:00Z")
    );
}

async fn setup_repo() -> Repository { Repository::new_in_memory().await.unwrap() }

struct OkProvider;
#[async_trait]
impl octopus_lib::providers::ReleaseProvider for OkProvider {
    async fn fetch_releases(&self, _owner: &str, _repo: &str) -> Result<FetchResult, ProviderError> {
        Ok(FetchResult { releases: vec![], etag: None, last_modified: None, http_status: 200 })
    }
}

struct TransientProvider;
#[async_trait]
impl octopus_lib::providers::ReleaseProvider for TransientProvider {
    async fn fetch_releases(&self, _owner: &str, _repo: &str) -> Result<FetchResult, ProviderError> {
        Err(ProviderError::Transient { message: "network".into(), retry_after_seconds: None })
    }
}

#[derive(Default)]
struct SuccessThenTransientProvider {
    calls: AtomicUsize,
}

#[async_trait]
impl octopus_lib::providers::ReleaseProvider for SuccessThenTransientProvider {
    async fn fetch_releases(&self, _owner: &str, _repo: &str) -> Result<FetchResult, ProviderError> {
        if self.calls.fetch_add(1, Ordering::SeqCst) == 0 {
            Ok(FetchResult { releases: vec![], etag: None, last_modified: None, http_status: 200 })
        } else {
            Err(ProviderError::Transient { message: "network".into(), retry_after_seconds: None })
        }
    }
}
