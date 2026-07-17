use crate::db::repository::{Repository, RepositoryError};
use crate::providers::{ProviderError, ProviderRegistry};
use chrono::{DateTime, Duration, SecondsFormat, Utc};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use tokio::sync::{watch, Mutex};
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
        let (completion, receiver) = watch::channel(Completion::Pending);
        active.insert(
            project_id.to_owned(),
            ActiveSync {
                id,
                cancel: cancel.clone(),
                completion: receiver,
            },
        );
        Some(SyncRegistration {
            manager: self.clone(),
            project_id: project_id.to_owned(),
            id,
            cancel,
            completion,
        })
    }

    pub async fn cancel(&self, project_id: &str) -> Result<(), CancelSyncError> {
        let active = self.inner.active.lock().await.get(project_id).cloned();
        let Some(mut active) = active else {
            return Ok(());
        };
        active.cancel.cancel();
        loop {
            let completion = active.completion.borrow().clone();
            match completion {
                Completion::Pending => {
                    if active.completion.changed().await.is_err() {
                        return Ok(());
                    }
                }
                Completion::Finished(result) => {
                    return result.map_err(CancelSyncError::Cleanup);
                }
            }
        }
    }
}

impl SyncRegistration {
    async fn finish(self, cancellation_cleanup: Result<(), String>) {
        let mut active = self.manager.inner.active.lock().await;
        if active
            .get(&self.project_id)
            .is_some_and(|entry| entry.id == self.id)
        {
            active.remove(&self.project_id);
        }
        drop(active);
        self.completion
            .send_replace(Completion::Finished(cancellation_cleanup));
    }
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
    let cancel = registration.cancel.clone();
    let outcome = run_registered_sync(&project_id, repo, providers, clock, cancel).await;
    let cleanup = match &outcome {
        Err(SyncError::CancellationRestore(error)) => Err(error.to_string()),
        _ => Ok(()),
    };
    registration.finish(cleanup).await;
    outcome
}

async fn run_registered_sync(
    project_id: &str,
    repo: &Repository,
    providers: &ProviderRegistry,
    clock: &dyn Clock,
    cancel: CancellationToken,
) -> Result<SyncProjectOutcome, SyncError> {
    let project = repo.get_project_record(project_id).await?;
    let previous = repo.get_sync_state("project", project_id).await?;
    let previous_attempts = previous
        .as_ref()
        .map(|state| state.attempt_count)
        .unwrap_or(0);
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
    let operation = async {
        match provider.fetch_releases(&project.owner, &project.repo).await {
            Ok(result) => {
                let release_count = result.releases.len();
                repo.apply_sync_result(&project, &result, &clock.now())
                    .await?;
                Ok(SyncProjectOutcome::Completed { release_count })
            }
            Err(error) => {
                let attempt = previous_attempts + 1;
                let (status, kind, message, next_retry) = match &error {
                    ProviderError::NotFound => {
                        ("failed", "not_found", "项目不存在".to_owned(), None)
                    }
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
                            let seconds = retry_after_seconds
                                .unwrap_or(60 * 2_i64.pow((attempt - 1) as u32));
                            (
                                "retrying",
                                "transient",
                                message.clone(),
                                Some(add_seconds(&clock.now(), seconds)),
                            )
                        }
                    }
                    ProviderError::Http { status, message } => (
                        "failed",
                        "http",
                        format!("http {status}: {message}"),
                        None,
                    ),
                    ProviderError::Normalization(message) => {
                        ("failed", "normalization", message.clone(), None)
                    }
                };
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
    };
    tokio::select! {
        biased;
        _ = cancel.cancelled() => {
            repo.restore_sync_state("project", project_id, previous.as_ref())
                .await
                .map_err(SyncError::CancellationRestore)?;
            Ok(SyncProjectOutcome::Cancelled)
        }
        result = operation => result,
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
