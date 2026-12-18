use async_trait::async_trait;
use octopus_lib::db::repository::Repository;
use octopus_lib::providers::{CanonicalRelease, SourceKind};
use octopus_lib::settings::{
    AiHeaderRecord, AiProfileRecord, TranslationMode, TranslationProviderId,
};
use octopus_lib::sync::Clock;
use octopus_lib::translation::provider::{
    TranslationError, TranslationProvider, TranslationRequest, TranslationResult,
    UnconfiguredTranslationProvider,
};
use octopus_lib::translation::{retranslate_release, translate_release, TranslationCoordinator, TranslationRegistry};
use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use httpmock::prelude::*;
use tokio::sync::{Mutex, Notify};

#[tokio::test]
async fn unconfigured_translation_provider_reports_a_stable_classification() {
    let provider = UnconfiguredTranslationProvider;
    let error = provider.translate(TranslationRequest {
        target_language: "zh-CN",
        title: Some("title"),
        body: "body",
    }).await.unwrap_err();
    assert!(matches!(error, TranslationError::Unconfigured));
}

#[tokio::test]
async fn ai_mode_persists_the_active_profile_uuid_as_translation_provider_id() {
    let server = MockServer::start_async().await;
    let request = server.mock_async(|when, then| {
        when.method(POST)
            .path("/v1/chat/completions")
            .header("authorization", "Bearer ai-secret")
            .header("x-workspace", "octopus");
        then.status(200).json_body(serde_json::json!({
            "choices": [{ "message": { "content": "AI translated release notes" } }]
        }));
    }).await;
    let profile_id = "018f4a86-7d2b-7a0f-9c93-5d1cf7bda001";
    let mut settings = octopus_lib::settings::SettingsRecord::default();
    settings.translation_mode = TranslationMode::Ai;
    settings.active_ai_profile_id = Some(profile_id.into());
    settings.ai_profiles = vec![AiProfileRecord {
        id: profile_id.into(),
        name: "Workspace AI".into(),
        base_url: format!("{}/v1", server.base_url()),
        model: "gpt-4.1-mini".into(),
        headers: vec![AiHeaderRecord { id: "workspace".into(), name: "X-Workspace".into() }],
    }];
    let credentials = HashMap::from([
        (octopus_lib::settings::credentials::CredentialKey::AiApiKey(profile_id.into()), "ai-secret".into()),
        (
            octopus_lib::settings::credentials::CredentialKey::AiHeaderValue {
                profile_id: profile_id.into(),
                header_id: "workspace".into(),
            },
            "octopus".into(),
        ),
    ]);
    let registry = TranslationRegistry::production(
        &settings,
        &credentials,
        reqwest::Client::new(),
        reqwest::Client::new(),
    );
    let (repo, release_id) = release_fixture("original release notes").await;

    let release = translate_release(&repo, &registry, &release_id, &FixedClock).await.unwrap();

    assert_eq!(registry.active_provider_id(), profile_id);
    assert_eq!(release.translation.status, "ready");
    assert_eq!(release.translation.provider_id, profile_id);
    assert_eq!(release.translation.translated_body.as_deref(), Some("AI translated release notes"));
    request.assert_hits_async(1).await;
}

#[tokio::test]
async fn ai_mode_with_a_persisted_header_missing_its_credential_is_unconfigured() {
    let server = MockServer::start_async().await;
    let request = server.mock_async(|when, then| {
        when.method(POST).path("/v1/chat/completions");
        then.status(200).json_body(serde_json::json!({
            "choices": [{ "message": { "content": "must not be returned" } }]
        }));
    }).await;
    let profile_id = "ai-profile-with-missing-header-credential";
    let mut settings = octopus_lib::settings::SettingsRecord::default();
    settings.translation_mode = TranslationMode::Ai;
    settings.active_ai_profile_id = Some(profile_id.into());
    settings.ai_profiles = vec![AiProfileRecord {
        id: profile_id.into(),
        name: "Missing Header Credential".into(),
        base_url: format!("{}/v1", server.base_url()),
        model: "gpt-4.1-mini".into(),
        headers: vec![AiHeaderRecord { id: "workspace".into(), name: "X-Workspace".into() }],
    }];
    let registry = TranslationRegistry::production(
        &settings,
        &HashMap::new(),
        reqwest::Client::new(),
        reqwest::Client::new(),
    );

    let error = registry.active_provider().translate(TranslationRequest {
        target_language: "zh-CN",
        title: None,
        body: "body",
    }).await.unwrap_err();

    assert_eq!(error, TranslationError::Unconfigured);
    request.assert_hits_async(0).await;
}
#[tokio::test]
async fn ready_translation_cache_is_scoped_to_dynamic_ai_profile_uuid() {
    let first_server = MockServer::start_async().await;
    let first_request = first_server.mock_async(|when, then| {
        when.method(POST).path("/v1/chat/completions");
        then.status(200).json_body(serde_json::json!({
            "choices": [{ "message": { "content": "first profile translation" } }]
        }));
    }).await;
    let second_server = MockServer::start_async().await;
    let second_request = second_server.mock_async(|when, then| {
        when.method(POST).path("/v1/chat/completions");
        then.status(200).json_body(serde_json::json!({
            "choices": [{ "message": { "content": "second profile translation" } }]
        }));
    }).await;
    let first_profile_id = "018f4a86-7d2b-7a0f-9c93-5d1cf7bda001";
    let second_profile_id = "018f4a86-7d2b-7a0f-9c93-5d1cf7bda002";
    let mut settings = octopus_lib::settings::SettingsRecord::default();
    settings.translation_mode = TranslationMode::Ai;
    settings.active_ai_profile_id = Some(first_profile_id.into());
    settings.ai_profiles = vec![
        AiProfileRecord {
            id: first_profile_id.into(),
            name: "First AI".into(),
            base_url: format!("{}/v1", first_server.base_url()),
            model: "gpt-4.1-mini".into(),
            headers: vec![],
        },
        AiProfileRecord {
            id: second_profile_id.into(),
            name: "Second AI".into(),
            base_url: format!("{}/v1", second_server.base_url()),
            model: "gpt-4.1-mini".into(),
            headers: vec![],
        },
    ];
    let first_registry = TranslationRegistry::production(
        &settings,
        &HashMap::new(),
        reqwest::Client::new(),
        reqwest::Client::new(),
    );
    let (repo, release_id) = release_fixture("original release notes").await;

    let first = translate_release(&repo, &first_registry, &release_id, &FixedClock).await.unwrap();
    let cached = translate_release(&repo, &first_registry, &release_id, &FixedClock).await.unwrap();

    assert_eq!(first.translation.provider_id, first_profile_id);
    assert_eq!(first.translation.translated_body.as_deref(), Some("first profile translation"));
    assert_eq!(cached.translation.translated_body.as_deref(), Some("first profile translation"));
    first_request.assert_hits_async(1).await;

    settings.active_ai_profile_id = Some(second_profile_id.into());
    let second_registry = TranslationRegistry::production(
        &settings,
        &HashMap::new(),
        reqwest::Client::new(),
        reqwest::Client::new(),
    );
    let after_switch = translate_release(&repo, &second_registry, &release_id, &FixedClock).await.unwrap();

    assert_eq!(after_switch.translation.provider_id, second_profile_id);
    assert_eq!(after_switch.translation.translated_body.as_deref(), Some("second profile translation"));
    first_request.assert_hits_async(1).await;
    second_request.assert_hits_async(1).await;
}


#[tokio::test]
async fn ai_mode_preserves_invalid_profile_configuration_and_persists_the_failure() {
    let server = MockServer::start_async().await;
    let request = server.mock_async(|when, then| {
        when.method(POST).path("/v1/chat/completions");
        then.status(200).json_body(serde_json::json!({
            "choices": [{ "message": { "content": "must not be returned" } }]
        }));
    }).await;
    let profile_id = "invalid-ai-profile";
    let mut settings = octopus_lib::settings::SettingsRecord::default();
    settings.translation_mode = TranslationMode::Ai;
    settings.active_ai_profile_id = Some(profile_id.into());
    settings.ai_profiles = vec![AiProfileRecord {
        id: profile_id.into(),
        name: "Invalid AI".into(),
        base_url: format!("{}/v1?workspace=octopus", server.base_url()),
        model: "gpt-4.1-mini".into(),
        headers: vec![],
    }];
    let registry = TranslationRegistry::production(
        &settings,
        &HashMap::new(),
        reqwest::Client::new(),
        reqwest::Client::new(),
    );

    let error = registry.active_provider().translate(TranslationRequest {
        target_language: "zh-CN",
        title: None,
        body: "body",
    }).await.unwrap_err();
    assert_eq!(error, TranslationError::InvalidRequest);

    let (repo, release_id) = release_fixture("original release notes").await;
    let release = translate_release(&repo, &registry, &release_id, &FixedClock).await.unwrap();

    assert_eq!(registry.active_provider_id(), profile_id);
    assert_eq!(release.translation.status, "failed");
    assert_eq!(release.translation.blocked_reason.as_deref(), Some("provider_invalid_request"));
    assert_eq!(release.translation.provider_id, profile_id);
    request.assert_hits_async(0).await;
}

#[tokio::test]
async fn ai_mode_with_a_missing_profile_is_unconfigured_but_keeps_the_requested_id() {
    let mut settings = octopus_lib::settings::SettingsRecord::default();
    settings.translation_mode = TranslationMode::Ai;
    settings.active_ai_profile_id = Some("missing-profile".into());
    let registry = TranslationRegistry::production(
        &settings,
        &HashMap::new(),
        reqwest::Client::new(),
        reqwest::Client::new(),
    );

    let error = registry.active_provider().translate(TranslationRequest {
        target_language: "zh-CN",
        title: None,
        body: "body",
    }).await.unwrap_err();

    assert_eq!(registry.active_provider_id(), "missing-profile");
    assert!(matches!(error, TranslationError::Unconfigured));
}

#[tokio::test]
async fn ai_mode_without_an_active_profile_uses_the_unconfigured_id() {
    let mut settings = octopus_lib::settings::SettingsRecord::default();
    settings.translation_mode = TranslationMode::Ai;
    settings.active_ai_profile_id = None;
    let registry = TranslationRegistry::production(
        &settings,
        &HashMap::new(),
        reqwest::Client::new(),
        reqwest::Client::new(),
    );

    assert_eq!(registry.active_provider_id(), "unconfigured");
    assert!(matches!(
        registry.active_provider().translate(TranslationRequest {
            target_language: "zh-CN",
            title: None,
            body: "body",
        }).await.unwrap_err(),
        TranslationError::Unconfigured,
    ));
}

#[test]
fn provider_mode_keeps_the_traditional_provider_id() {
    let mut settings = octopus_lib::settings::SettingsRecord::default();
    settings.translation_mode = TranslationMode::Provider;
    settings.active_translation_provider = TranslationProviderId::Microsoft;

    let registry = TranslationRegistry::production(
        &settings,
        &HashMap::new(),
        reqwest::Client::new(),
        reqwest::Client::new(),
    );

    assert_eq!(registry.active_provider_id(), "microsoft");
}

#[tokio::test]
async fn release_detail_returns_original_body_and_blocked_translation() {
    let repo = Repository::new_in_memory().await.unwrap();
    let group = repo.ensure_default_group().await.unwrap();
    let project = repo.add_or_move_project(&group.id, SourceKind::Github, "cli", "cli").await.unwrap();
    repo.upsert_release_with_assets(&project.id, &CanonicalRelease {
        source: SourceKind::Github, external_id: "1".into(), tag_name: "v1".into(), title: Some("v1".into()),
        original_body: "original release notes".into(), published_at: Some("2026-01-01T00:00:00Z".into()),
        source_url: Some("https://github.com/cli/cli/releases/tag/v1".into()), author_name: None,
        is_draft: false, is_prerelease: false, metadata_json: "{}".into(), assets: vec![]
    }).await.unwrap();

    let releases = repo.list_releases(&project.id).await.unwrap();
    let detail = repo.get_release(&releases[0].id).await.unwrap();
    assert_eq!(detail.original_body, "original release notes");
    assert_eq!(detail.translation.status, "blocked");
    assert_eq!(detail.translation.blocked_reason.as_deref(), Some("provider_unconfigured"));
}

#[derive(Clone)]
struct FixedClock;

impl Clock for FixedClock {
    fn now(&self) -> String { "2026-07-11T12:00:00Z".into() }
}

#[derive(Clone)]
struct CountingProvider {
    calls: Arc<AtomicUsize>,
    outcome: Result<&'static str, TranslationError>,
}

impl CountingProvider {
    fn succeeds(body: &'static str) -> Self {
        Self { calls: Arc::new(AtomicUsize::new(0)), outcome: Ok(body) }
    }

    fn fails(error: TranslationError) -> Self {
        Self { calls: Arc::new(AtomicUsize::new(0)), outcome: Err(error) }
    }

    fn calls(&self) -> usize { self.calls.load(Ordering::SeqCst) }
}

#[async_trait]
impl TranslationProvider for CountingProvider {
    async fn translate(&self, request: TranslationRequest<'_>) -> Result<TranslationResult, TranslationError> {
        assert_eq!(request.target_language, "zh-CN");
        assert_eq!(request.body, "original release notes");
        self.calls.fetch_add(1, Ordering::SeqCst);
        self.outcome.clone().map(|translated_body| TranslationResult { translated_body: translated_body.into() })
    }
}

#[tokio::test]
async fn ready_translation_cache_is_scoped_to_traditional_provider_identity() {
    let (repo, release_id) = release_fixture("original release notes").await;
    let first_provider = CountingProvider::succeeds("first cached translation");
    let first_registry = TranslationRegistry::for_tests(
        TranslationProviderId::Google,
        Arc::new(first_provider.clone()),
    );

    let first = translate_release(&repo, &first_registry, &release_id, &FixedClock).await.unwrap();
    let second = translate_release(&repo, &first_registry, &release_id, &FixedClock).await.unwrap();

    assert_eq!(first.translation.status, "ready");
    assert_eq!(first.translation.translated_body.as_deref(), Some("first cached translation"));
    assert_eq!(second.translation.translated_body.as_deref(), Some("first cached translation"));
    assert_eq!(first_provider.calls(), 1, "the same provider and source hash must use the cache");

    let switched_provider = CountingProvider::succeeds("replacement translation");
    let switched_registry = TranslationRegistry::for_tests(
        TranslationProviderId::Microsoft,
        Arc::new(switched_provider.clone()),
    );
    let after_switch = translate_release(&repo, &switched_registry, &release_id, &FixedClock).await.unwrap();

    assert_eq!(after_switch.translation.provider_id, "microsoft");
    assert_eq!(after_switch.translation.translated_body.as_deref(), Some("replacement translation"));
    assert_eq!(switched_provider.calls(), 1, "a provider change must invalidate cached content");
}

#[tokio::test]
async fn forced_retranslation_bypasses_only_the_same_provider_ready_cache() {
    let (repo, release_id) = release_fixture("original release notes").await;
    let first_provider = CountingProvider::succeeds("first cached translation");
    let first_registry = TranslationRegistry::for_tests(
        TranslationProviderId::Google,
        Arc::new(first_provider.clone()),
    );

    let first = translate_release(&repo, &first_registry, &release_id, &FixedClock).await.unwrap();

    let replacement_provider = CountingProvider::succeeds("replacement translation");
    let replacement_registry = TranslationRegistry::for_tests(
        TranslationProviderId::Google,
        Arc::new(replacement_provider.clone()),
    );
    let cached = translate_release(&repo, &replacement_registry, &release_id, &FixedClock).await.unwrap();
    let replaced = retranslate_release(&repo, &replacement_registry, &release_id, &FixedClock).await.unwrap();

    assert_eq!(first.translation.translated_body.as_deref(), Some("first cached translation"));
    assert_eq!(cached.translation.translated_body.as_deref(), Some("first cached translation"));
    assert_eq!(replacement_provider.calls(), 1, "only forced retranslation may bypass the ready cache");
    assert_eq!(replaced.translation.provider_id, "google");
    assert_eq!(replaced.translation.translated_body.as_deref(), Some("replacement translation"));
}


#[tokio::test]
async fn concurrent_same_release_and_hash_coalesce_to_one_provider_call_and_both_return_ready() {
    let (repo, release_id) = release_fixture("original release notes").await;
    let provider = ConcurrentProvider {
        calls: Arc::new(AtomicUsize::new(0)),
        started: Arc::new(Notify::new()),
        finish: Arc::new(Notify::new()),
    };
    let registry = TranslationRegistry::for_tests(
        TranslationProviderId::Google,
        Arc::new(provider.clone()),
    );
    let first_repo = repo.clone();
    let first_registry = registry.clone();
    let first_release = release_id.clone();
    let first = tokio::spawn(async move {
        translate_release(&first_repo, &first_registry, &first_release, &FixedClock).await
    });
    provider.started.notified().await;

    let second_repo = repo.clone();
    let second_release = release_id.clone();
    let second = tokio::spawn(async move {
        translate_release(&second_repo, &registry, &second_release, &FixedClock).await
    });
    tokio::task::yield_now().await;
    provider.finish.notify_one();

    let first = first.await.unwrap().unwrap();
    let second = second.await.unwrap().unwrap();
    for release in [first, second] {
        assert_eq!(release.translation.status, "ready");
        assert_eq!(release.translation.translated_body.as_deref(), Some("coalesced translation"));
    }
    assert_eq!(provider.calls.load(Ordering::SeqCst), 1);
}


#[tokio::test]
async fn runtime_registry_replacement_keeps_same_release_translation_coalesced() {
    let (repo, release_id) = release_fixture("original release notes").await;
    let provider = ConcurrentProvider {
        calls: Arc::new(AtomicUsize::new(0)),
        started: Arc::new(Notify::new()),
        finish: Arc::new(Notify::new()),
    };
    let coordinator = TranslationCoordinator::default();
    let registry_before_settings_save = TranslationRegistry::for_tests_with_coordinator(
        TranslationProviderId::Google,
        Arc::new(provider.clone()),
        coordinator.clone(),
    );
    let first_repo = repo.clone();
    let first_release = release_id.clone();
    let first = tokio::spawn(async move {
        translate_release(
            &first_repo,
            &registry_before_settings_save,
            &first_release,
            &FixedClock,
        ).await
    });
    provider.started.notified().await;

    // A settings save replaces RuntimeServices and therefore its registry, but the
    // app-owned coordinator must remain shared across the old and new snapshots.
    let registry_after_settings_save = TranslationRegistry::for_tests_with_coordinator(
        TranslationProviderId::Google,
        Arc::new(provider.clone()),
        coordinator,
    );
    let second_repo = repo.clone();
    let second_release = release_id.clone();
    let second = tokio::spawn(async move {
        translate_release(
            &second_repo,
            &registry_after_settings_save,
            &second_release,
            &FixedClock,
        ).await
    });
    tokio::task::yield_now().await;
    provider.finish.notify_one();

    let first = first.await.unwrap().unwrap();
    let second = second.await.unwrap().unwrap();
    for release in [first, second] {
        assert_eq!(release.translation.status, "ready");
        assert_eq!(release.translation.translated_body.as_deref(), Some("coalesced translation"));
    }
    assert_eq!(provider.calls.load(Ordering::SeqCst), 1);
}
#[derive(Clone)]
struct ConcurrentProvider {
    calls: Arc<AtomicUsize>,
    started: Arc<Notify>,
    finish: Arc<Notify>,
}

#[async_trait]
impl TranslationProvider for ConcurrentProvider {
    async fn translate(&self, _request: TranslationRequest<'_>) -> Result<TranslationResult, TranslationError> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        self.started.notify_one();
        self.finish.notified().await;
        Ok(TranslationResult { translated_body: "coalesced translation".into() })
    }
}
#[tokio::test]
async fn changed_release_body_invalidates_ready_content_and_calls_the_provider_again() {
    let (repo, release_id) = release_fixture("original release notes").await;
    let first_provider = CountingProvider::succeeds("translation for original hash");
    let first_registry = TranslationRegistry::for_tests(
        TranslationProviderId::Google,
        Arc::new(first_provider),
    );
    translate_release(&repo, &first_registry, &release_id, &FixedClock).await.unwrap();

    upsert_release(&repo, "changed release notes").await;
    let stale = repo.get_release(&release_id).await.unwrap();
    assert_eq!(stale.translation.status, "stale");
    assert_eq!(stale.translation.translated_body, None, "a checksum/source_hash mismatch must never expose old translated bytes");

    let changed_provider = BodyAwareProvider { calls: Arc::new(AtomicUsize::new(0)) };
    let changed_registry = TranslationRegistry::for_tests(
        TranslationProviderId::Baidu,
        Arc::new(changed_provider.clone()),
    );
    let refreshed = translate_release(&repo, &changed_registry, &release_id, &FixedClock).await.unwrap();

    assert_eq!(changed_provider.calls.load(Ordering::SeqCst), 1);
    assert_eq!(refreshed.translation.provider_id, "baidu");
    assert_eq!(refreshed.translation.translated_body.as_deref(), Some("translation for changed release notes"));
}

#[derive(Clone)]
struct BodyAwareProvider { calls: Arc<AtomicUsize> }

#[async_trait]
impl TranslationProvider for BodyAwareProvider {
    async fn translate(&self, request: TranslationRequest<'_>) -> Result<TranslationResult, TranslationError> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        Ok(TranslationResult { translated_body: format!("translation for {}", request.body) })
    }
}

#[tokio::test]
async fn stale_success_and_error_compare_and_set_writes_are_rejected() {
    let (repo, release_id) = release_fixture("original release notes").await;
    let old = repo.load_translation_job(&release_id, "zh-CN").await.unwrap();
    upsert_release(&repo, "changed release notes").await;

    let ready_applied = repo.compare_and_mark_translation_ready(
        &release_id,
        "zh-CN",
        &old.source_hash,
        "google",
        "late translated body",
    ).await.unwrap();
    let error_applied = repo.compare_and_mark_translation_error(
        &release_id,
        "zh-CN",
        &old.source_hash,
        "google",
        "failed",
        "provider_invalid_request",
    ).await.unwrap();

    assert!(!ready_applied);
    assert!(!error_applied);
    let current = repo.get_release(&release_id).await.unwrap();
    assert_ne!(current.translation.translated_body.as_deref(), Some("late translated body"));
}

#[tokio::test]
async fn unchanged_sync_keeps_job_and_failed_refresh_keeps_last_translation() {
    let (repo, id) = release_fixture("original release notes").await;
    let slow = BlockingProvider::new(Ok("cached translation"));
    let registry = TranslationRegistry::for_tests(TranslationProviderId::Google, Arc::new(slow.clone()));
    let db = repo.clone();
    let release_id = id.clone();
    let task = tokio::spawn(async move { translate_release(&db, &registry, &release_id, &FixedClock).await });
    slow.started.notified().await;
    upsert_release(&repo, "original release notes").await;
    slow.finish.notify_one();
    assert_eq!(task.await.unwrap().unwrap().translation.status, "ready");
    let registry = TranslationRegistry::for_tests(TranslationProviderId::Google, Arc::new(CountingProvider::fails(TranslationError::Timeout)));
    let result = retranslate_release(&repo, &registry, &id, &FixedClock).await.unwrap();
    assert_eq!(result.translation.translated_body.as_deref(), Some("cached translation"));
    assert_eq!(result.translation.blocked_reason.as_deref(), Some("provider_transient"));
}

#[tokio::test]
async fn source_update_during_a_blocked_provider_request_rejects_old_success_and_old_failure() {
    for outcome in [Ok("late success"), Err(TranslationError::Transient)] {
        let (repo, release_id) = release_fixture("original release notes").await;
        let provider = BlockingProvider::new(outcome);
        let registry = TranslationRegistry::for_tests(
            TranslationProviderId::Microsoft,
            Arc::new(provider.clone()),
        );
        let task_repo = repo.clone();
        let task_release_id = release_id.clone();
        let task = tokio::spawn(async move {
            translate_release(&task_repo, &registry, &task_release_id, &FixedClock).await
        });

        provider.started.notified().await;
        upsert_release(&repo, "changed release notes").await;
        provider.finish.notify_one();

        let error = task.await.unwrap().unwrap_err();
        assert_eq!(error.code, "source_changed");
        assert!(!error.message.contains("late success"));
        assert!(!error.message.contains("original release notes"));
        let current = repo.get_release(&release_id).await.unwrap();
        assert_eq!(current.original_body, "changed release notes");
        assert_eq!(current.translation.translated_body, None);
    }
}

#[derive(Clone)]
struct BlockingProvider {
    started: Arc<Notify>,
    finish: Arc<Notify>,
    outcome: Arc<Mutex<Option<Result<&'static str, TranslationError>>>>,
}

impl BlockingProvider {
    fn new(outcome: Result<&'static str, TranslationError>) -> Self {
        Self {
            started: Arc::new(Notify::new()),
            finish: Arc::new(Notify::new()),
            outcome: Arc::new(Mutex::new(Some(outcome))),
        }
    }
}

#[async_trait]
impl TranslationProvider for BlockingProvider {
    async fn translate(&self, _request: TranslationRequest<'_>) -> Result<TranslationResult, TranslationError> {
        self.started.notify_one();
        self.finish.notified().await;
        self.outcome.lock().await.take().unwrap()
            .map(|translated_body| TranslationResult { translated_body: translated_body.into() })
    }
}

#[tokio::test]
async fn command_maps_provider_failures_to_stable_statuses_and_codes_without_automatic_retries() {
    let cases = [
        ("unconfigured", TranslationError::Unconfigured, "blocked", "provider_unconfigured"),
        ("authentication", TranslationError::Authentication, "blocked", "provider_authentication"),
        ("rate limited", TranslationError::RateLimited { retry_after_seconds: Some(29) }, "retrying", "provider_rate_limited"),
        ("transient", TranslationError::Transient, "retrying", "provider_transient"),
        ("timeout", TranslationError::Timeout, "retrying", "provider_transient"),
        ("network", TranslationError::Network, "retrying", "provider_transient"),
        ("HTTP 500", TranslationError::Http { status: 500 }, "retrying", "provider_transient"),
        ("HTTP 418", TranslationError::Http { status: 418 }, "failed", "provider_invalid_request"),
        ("HTTP redirect", TranslationError::Http { status: 302 }, "failed", "provider_error"),

        ("permanent 4xx", TranslationError::InvalidRequest, "failed", "provider_invalid_request"),
        ("not found", TranslationError::NotFound, "failed", "provider_invalid_request"),
        ("malformed provider response", TranslationError::Provider, "failed", "provider_error"),
    ];

    for (name, provider_error, expected_status, expected_code) in cases {
        let (repo, release_id) = release_fixture("original release notes").await;
        let provider = CountingProvider::fails(provider_error);
        let registry = TranslationRegistry::for_tests(
            TranslationProviderId::Google,
            Arc::new(provider.clone()),
        );

        let release = translate_release(&repo, &registry, &release_id, &FixedClock).await
            .unwrap_or_else(|error| panic!("{name}: unexpected command error {}: {}", error.code, error.message));

        assert_eq!(release.translation.status, expected_status, "{name}");
        assert_eq!(release.translation.blocked_reason.as_deref(), Some(expected_code), "{name}");
        assert_eq!(release.translation.translated_body, None, "{name}");
        assert_eq!(provider.calls(), 1, "{name}: command must make exactly one provider request");
        let serialized = serde_json::to_string(&release.translation).unwrap();
        assert!(!serialized.contains("google-api-key"));
        assert!(!serialized.contains("https://translation.example/secret"));
    }
}

async fn release_fixture(body: &str) -> (Repository, String) {
    let repo = Repository::new_in_memory().await.unwrap();
    let group = repo.ensure_default_group().await.unwrap();
    let project = repo.add_or_move_project(&group.id, SourceKind::Github, "cli", "cli").await.unwrap();
    let release_id = upsert_release_for_project(&repo, &project.id, body).await;
    (repo, release_id)
}

async fn upsert_release(repo: &Repository, body: &str) -> String {
    let groups = repo.list_groups().await.unwrap();
    let project_id = groups.iter().flat_map(|group| &group.projects).next().unwrap().id.clone();
    upsert_release_for_project(repo, &project_id, body).await
}

async fn upsert_release_for_project(repo: &Repository, project_id: &str, body: &str) -> String {
    repo.upsert_release_with_assets(project_id, &CanonicalRelease {
        source: SourceKind::Github,
        external_id: "1".into(),
        tag_name: "v1".into(),
        title: Some("v1".into()),
        original_body: body.into(),
        published_at: Some("2026-01-01T00:00:00Z".into()),
        source_url: Some("https://github.com/cli/cli/releases/tag/v1".into()),
        author_name: None,
        is_draft: false,
        is_prerelease: false,
        metadata_json: "{}".into(),
        assets: vec![],
    }).await.unwrap()
}
