pub mod baidu;
pub mod google;
pub mod libretranslate;
pub mod microsoft;
pub mod openai;
pub mod provider;
pub mod registry;

pub use registry::{TranslationCoordinator, TranslationRegistry};

use crate::db::models::ReleaseView;
use crate::db::repository::{Repository, RepositoryError};
use crate::sync::Clock;
use provider::{TranslationError, TranslationRequest};
use serde::Serialize;

#[derive(Debug, Serialize)]
pub struct TranslationCommandError {
    pub code: String,
    pub message: String,
}

impl TranslationCommandError {
    fn source_changed() -> Self {
        Self { code: "source_changed".into(), message: "Release content changed during translation".into() }
    }
    fn repository(_: RepositoryError) -> Self {
        Self { code: "translation_failed".into(), message: "Translation state could not be saved".into() }
    }
}

enum ReadyCachePolicy {
    Use,
    Bypass,
}

pub async fn translate_release(
    repo: &Repository,
    registry: &TranslationRegistry,
    release_id: &str,
    clock: &dyn Clock,
) -> Result<ReleaseView, TranslationCommandError> {
    translate_release_with_policy(repo, registry, release_id, clock, ReadyCachePolicy::Use).await
}

pub async fn retranslate_release(
    repo: &Repository,
    registry: &TranslationRegistry,
    release_id: &str,
    clock: &dyn Clock,
) -> Result<ReleaseView, TranslationCommandError> {
    translate_release_with_policy(repo, registry, release_id, clock, ReadyCachePolicy::Bypass).await
}

async fn translate_release_with_policy(
    repo: &Repository,
    registry: &TranslationRegistry,
    release_id: &str,
    clock: &dyn Clock,
    ready_cache: ReadyCachePolicy,
) -> Result<ReleaseView, TranslationCommandError> {
    let _started_at = clock.now();
    let language = "zh-CN";
    let _release_lease = registry.acquire_release(release_id).await;
    let job = repo.load_translation_job(release_id, language).await.map_err(TranslationCommandError::repository)?;
    let provider_id = registry.active_provider_id();
    if matches!(ready_cache, ReadyCachePolicy::Use)
        && job.status == "ready"
        && job.translation_source_hash == job.source_hash
        && job.provider_id == provider_id
        && job.translated_body.is_some()
    {
        return repo.get_release(release_id).await.map_err(TranslationCommandError::repository);
    }

    if !repo.prepare_translation_job(release_id, language, &job.source_hash, provider_id).await.map_err(TranslationCommandError::repository)? {
        return Err(TranslationCommandError::source_changed());
    }

    let request = TranslationRequest { target_language: language, title: job.title.as_deref(), body: &job.body };
    match registry.active_provider().translate(request).await {
        Ok(result) => {
            if !repo.compare_and_mark_translation_ready(release_id, language, &job.source_hash, provider_id, &result.translated_body).await.map_err(TranslationCommandError::repository)? {
                return Err(TranslationCommandError::source_changed());
            }
        }
        Err(error) => {
            let (status, reason) = match error {
                TranslationError::Unconfigured => ("blocked", "provider_unconfigured"),
                TranslationError::Authentication => ("blocked", "provider_authentication"),
                TranslationError::RateLimited { .. } => ("retrying", "provider_rate_limited"),
                TranslationError::Transient => ("retrying", "provider_transient"),
                TranslationError::Timeout => ("retrying", "provider_transient"),
                TranslationError::Network => ("retrying", "provider_transient"),
                TranslationError::Http { status: 500..=599 } => ("retrying", "provider_transient"),
                TranslationError::Http { status: 400..=499 } => ("failed", "provider_invalid_request"),
                TranslationError::Http { .. } => ("failed", "provider_error"),

                TranslationError::InvalidRequest => ("failed", "provider_invalid_request"),
                TranslationError::NotFound => ("failed", "provider_invalid_request"),
                TranslationError::Provider => ("failed", "provider_error"),
            };
            if !repo.compare_and_mark_translation_error(release_id, language, &job.source_hash, provider_id, status, reason).await.map_err(TranslationCommandError::repository)? {
                return Err(TranslationCommandError::source_changed());
            }
        }
    }
    repo.get_release(release_id).await.map_err(TranslationCommandError::repository)
}
