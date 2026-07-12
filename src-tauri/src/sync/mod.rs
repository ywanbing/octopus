use crate::db::repository::Repository;
use crate::providers::{ProviderError, ProviderRegistry};
use chrono::{DateTime, Duration, SecondsFormat, Utc};
use uuid::Uuid;

#[derive(Debug, thiserror::Error)]
pub enum SyncError { #[error("repository: {0}")] Repository(#[from] crate::db::repository::RepositoryError), #[error("provider: {0}")] Provider(#[from] ProviderError), #[error("invalid project id")] InvalidProjectId }
pub struct SyncProjectOutcome { pub release_count: usize }
pub trait Clock: Send + Sync { fn now(&self) -> String; }
pub struct SystemClock;
impl Clock for SystemClock { fn now(&self) -> String { Utc::now().to_rfc3339_opts(SecondsFormat::Secs, true) } }
pub struct FixedClock { now: String }
impl FixedClock { pub fn new(now: &str) -> Self { Self { now: now.into() } } }
impl Clock for FixedClock { fn now(&self) -> String { self.now.clone() } }

pub async fn sync_project(project_id: Uuid, repo: &Repository, providers: &ProviderRegistry, clock: &dyn Clock) -> Result<SyncProjectOutcome, SyncError> {
    let project_id = project_id.to_string();
    let project = repo.get_project_record(&project_id).await?;
    let provider = providers.provider(project.source);
    repo.upsert_sync_state("project", &project.id, project.source.as_str(), "syncing", repo.get_sync_state("project", &project.id).await?.map(|s| s.attempt_count).unwrap_or(0), None, None, None, None, None, None, None, None).await?;
    match provider.fetch_releases(&project.owner, &project.repo).await {
        Ok(result) => {
            if result.http_status != 304 {
                for release in &result.releases { repo.upsert_release_with_assets(&project.id, release).await?; }
            }
            repo.prune_releases_for_project(&project.id).await?;
            repo.upsert_sync_state("project", &project.id, project.source.as_str(), "ready", 0, Some(&clock.now()), None, None, None, None, result.etag.as_deref(), result.last_modified.as_deref(), Some(result.http_status as i64)).await?;
            Ok(SyncProjectOutcome { release_count: result.releases.len() })
        }
        Err(err) => {
            let previous = repo.get_sync_state("project", &project.id).await?.map(|s| s.attempt_count).unwrap_or(0);
            let attempt = previous + 1;
            let (status, kind, msg, next_retry) = match &err {
                ProviderError::NotFound => ("failed", "not_found", "项目不存在".to_string(), None),
                ProviderError::Forbidden { message } => ("blocked", "forbidden", message.clone(), None),
                ProviderError::Transient { message, retry_after_seconds } => {
                    if attempt >= 3 { ("failed", "transient", message.clone(), None) } else { ("retrying", "transient", message.clone(), Some(add_seconds(&clock.now(), retry_after_seconds.unwrap_or(60 * 2_i64.pow((attempt - 1) as u32))))) }
                }
                ProviderError::Http { status, message } => ("failed", "http", format!("http {status}: {message}"), None),
                ProviderError::Normalization(message) => ("failed", "normalization", message.clone(), None),
            };
            repo.upsert_sync_state("project", &project.id, project.source.as_str(), status, attempt, None, Some(&clock.now()), next_retry.as_deref(), Some(kind), Some(&msg), None, None, None).await?;
            Err(SyncError::Provider(err))
        }
    }
}
fn add_seconds(now: &str, seconds: i64) -> String { DateTime::parse_from_rfc3339(now).unwrap().with_timezone(&Utc).checked_add_signed(Duration::seconds(seconds)).unwrap().to_rfc3339_opts(SecondsFormat::Secs, true) }
