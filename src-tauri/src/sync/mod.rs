use crate::db::models::SyncStateRecord;
use crate::db::repository::{Repository, RepositoryError};
use crate::providers::{ProviderError, ProviderRegistry};
use chrono::{DateTime, Duration, SecondsFormat, Utc};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use tokio::sync::{watch, Mutex, Notify};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

#[derive(Debug, thiserror::Error)]
pub enum SyncError {
    #[error("repository: {0}")]
    Repository(#[from] RepositoryError),
    #[error("provider: {0}")]
    Provider(#[from] ProviderError),
    #[error("cancellation restore: {0}")]
    CancellationRestore(RepositoryError),
    #[error("invalid project id")]
    InvalidProjectId,
}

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

#[derive(Clone, Copy, PartialEq, Eq)]
enum SyncPhase {
    Cancellable,
    Committing,
}

#[derive(Clone)]
struct ActiveSync {
    id: u64,
    cancel: CancellationToken,
    completion: watch::Receiver<Completion>,
    cleanup: Arc<Mutex<Option<CancellationCleanup>>>,
    phase: Arc<Mutex<SyncPhase>>,
    cleanup_finished: Arc<Notify>,
}

struct CancellationCleanup {
    repo: Repository,
    project_id: String,
    previous: Option<SyncStateRecord>,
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
    cleanup: Arc<Mutex<Option<CancellationCleanup>>>,
    phase: Arc<Mutex<SyncPhase>>,
    cleanup_finished: Arc<Notify>,
}

impl SyncManager {
    pub fn new() -> Self {
        Self::default()
    }

    async fn register(&self, project_id: &str) -> Option<SyncRegistration> {
        let mut active = self.inner.active.lock().await;
        if active.contains_key(project_id) {
            return None;
        }
        let id = self.inner.next_id.fetch_add(1, Ordering::Relaxed);
        let cancel = CancellationToken::new();
        let cleanup = Arc::new(Mutex::new(None));
        let phase = Arc::new(Mutex::new(SyncPhase::Cancellable));
        let cleanup_finished = Arc::new(Notify::new());
        let (completion, receiver) = watch::channel(Completion::Pending);
        active.insert(
            project_id.to_owned(),
            ActiveSync {
                id,
                cancel: cancel.clone(),
                completion: receiver,
                cleanup: cleanup.clone(),
                phase: phase.clone(),
                cleanup_finished: cleanup_finished.clone(),
            },
        );
        Some(SyncRegistration {
            manager: self.clone(),
            project_id: project_id.to_owned(),
            id,
            cancel,
            completion,
            cleanup,
            phase,
            cleanup_finished,
        })
    }

    pub async fn cancel(&self, project_id: &str) -> Result<(), CancelSyncError> {
        let active = self.inner.active.lock().await.get(project_id).cloned();
        let Some(mut active) = active else {
            return Ok(());
        };
        {
            let phase = active.phase.lock().await;
            if *phase == SyncPhase::Cancellable {
                active.cancel.cancel();
            }
        }
        loop {
            let completion = active.completion.borrow().clone();
            match completion {
                Completion::Pending => {
                    if active.completion.changed().await.is_err() {
                        return Ok(());
                    }
                }
                Completion::Finished(Ok(())) => return Ok(()),
                Completion::Finished(Err(_)) => {
                    restore_cleanup(&active.cleanup)
                        .await
                        .map_err(|error| CancelSyncError::Cleanup(error.to_string()))?;
                    let mut active_syncs = self.inner.active.lock().await;
                    if active_syncs
                        .get(project_id)
                        .is_some_and(|entry| entry.id == active.id)
                    {
                        active_syncs.remove(project_id);
                    }
                    drop(active_syncs);
                    active.cleanup_finished.notify_one();
                    return Ok(());
                }
            }
        }
    }
}

impl SyncRegistration {
    async fn prepare_cleanup(&self, repo: &Repository, previous: Option<SyncStateRecord>) {
        *self.cleanup.lock().await = Some(CancellationCleanup {
            repo: repo.clone(),
            project_id: self.project_id.clone(),
            previous,
        });
    }

    async fn restore_previous(&self) -> Result<(), RepositoryError> {
        restore_cleanup(&self.cleanup).await
    }

    async fn begin_commit(&self) -> bool {
        let mut phase = self.phase.lock().await;
        if self.cancel.is_cancelled() {
            return false;
        }
        *phase = SyncPhase::Committing;
        true
    }

    async fn wait_for_cleanup(&self) {
        self.cleanup_finished.notified().await;
    }

    async fn finish(&self, cancellation_cleanup: Result<(), String>) {
        let cleanup_succeeded = cancellation_cleanup.is_ok();
        if cleanup_succeeded {
            let mut active = self.manager.inner.active.lock().await;
            if active
                .get(&self.project_id)
                .is_some_and(|entry| entry.id == self.id)
            {
                active.remove(&self.project_id);
            }
        }
        self.completion
            .send_replace(Completion::Finished(cancellation_cleanup));
    }
}

async fn restore_cleanup(
    cleanup: &Mutex<Option<CancellationCleanup>>,
) -> Result<(), RepositoryError> {
    let mut cleanup = cleanup.lock().await;
    let Some(pending) = cleanup.as_ref() else {
        return Ok(());
    };
    pending
        .repo
        .restore_sync_state("project", &pending.project_id, pending.previous.as_ref())
        .await?;
    cleanup.take();
    Ok(())
}

pub trait Clock: Send + Sync {
    fn now(&self) -> String;
}

pub struct SystemClock;

impl Clock for SystemClock {
    fn now(&self) -> String {
        Utc::now().to_rfc3339_opts(SecondsFormat::Secs, true)
    }
}

pub struct FixedClock {
    now: String,
}

impl FixedClock {
    pub fn new(now: &str) -> Self {
        Self { now: now.into() }
    }
}

impl Clock for FixedClock {
    fn now(&self) -> String {
        self.now.clone()
    }
}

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
    let outcome = run_registered_sync(&project_id, repo, providers, clock, &registration).await;
    let cleanup = match &outcome {
        Err(SyncError::CancellationRestore(error)) => Err(error.to_string()),
        _ => Ok(()),
    };
    let cleanup_failed = cleanup.is_err();
    registration.finish(cleanup).await;
    if cleanup_failed {
        registration.wait_for_cleanup().await;
    }
    outcome
}

async fn run_registered_sync(
    project_id: &str,
    repo: &Repository,
    providers: &ProviderRegistry,
    clock: &dyn Clock,
    registration: &SyncRegistration,
) -> Result<SyncProjectOutcome, SyncError> {
    let project = repo.get_project_record(project_id).await?;
    let previous = repo.get_sync_state("project", project_id).await?;
    let previous_attempts = previous
        .as_ref()
        .map(|state| state.attempt_count)
        .unwrap_or(0);
    registration.prepare_cleanup(repo, previous).await;
    repo.upsert_sync_state(
        "project",
        project_id,
        project.source.as_str(),
        "syncing",
        previous_attempts,
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        None,
    )
    .await?;
    let provider = providers.provider(project.source);
    let fetch_result = tokio::select! {
        biased;
        _ = registration.cancel.cancelled() => {
            registration
                .restore_previous()
                .await
                .map_err(SyncError::CancellationRestore)?;
            return Ok(SyncProjectOutcome::Cancelled);
        }
        result = provider.fetch_releases(&project.owner, &project.repo) => result,
    };

    match fetch_result {
        Ok(result) => {
            let release_count = result.releases.len();
            let synced_at = clock.now();
            let pending = tokio::select! {
                biased;
                _ = registration.cancel.cancelled() => {
                    registration
                        .restore_previous()
                        .await
                        .map_err(SyncError::CancellationRestore)?;
                    return Ok(SyncProjectOutcome::Cancelled);
                }
                pending = repo.prepare_sync_result(&project, &result, &synced_at) => pending?,
            };
            if !registration.begin_commit().await {
                drop(pending);
                registration
                    .restore_previous()
                    .await
                    .map_err(SyncError::CancellationRestore)?;
                return Ok(SyncProjectOutcome::Cancelled);
            }
            pending.commit().await?;
            Ok(SyncProjectOutcome::Completed { release_count })
        }
        Err(error) => {
            let attempt = previous_attempts + 1;
            let (status, kind, message, next_retry) = match &error {
                ProviderError::NotFound => ("failed", "not_found", "项目不存在".to_owned(), None),
                ProviderError::Forbidden { message } => {
                    ("blocked", "forbidden", message.clone(), None)
                }
                ProviderError::Transient {
                    message,
                    retry_after_seconds,
                } => {
                    if attempt >= 3 {
                        ("failed", "transient", message.clone(), None)
                    } else {
                        let seconds =
                            retry_after_seconds.unwrap_or(60 * 2_i64.pow((attempt - 1) as u32));
                        (
                            "retrying",
                            "transient",
                            message.clone(),
                            Some(add_seconds(&clock.now(), seconds)),
                        )
                    }
                }
                ProviderError::Http { status, message } => {
                    ("failed", "http", format!("http {status}: {message}"), None)
                }
                ProviderError::Normalization(message) => {
                    ("failed", "normalization", message.clone(), None)
                }
            };
            if !registration.begin_commit().await {
                registration
                    .restore_previous()
                    .await
                    .map_err(SyncError::CancellationRestore)?;
                return Ok(SyncProjectOutcome::Cancelled);
            }
            repo.upsert_sync_state(
                "project",
                project_id,
                project.source.as_str(),
                status,
                attempt,
                None,
                Some(&clock.now()),
                next_retry.as_deref(),
                Some(kind),
                Some(&message),
                None,
                None,
                None,
            )
            .await?;
            Err(SyncError::Provider(error))
        }
    }
}

fn add_seconds(now: &str, seconds: i64) -> String {
    DateTime::parse_from_rfc3339(now)
        .unwrap()
        .with_timezone(&Utc)
        .checked_add_signed(Duration::seconds(seconds))
        .unwrap()
        .to_rfc3339_opts(SecondsFormat::Secs, true)
}
