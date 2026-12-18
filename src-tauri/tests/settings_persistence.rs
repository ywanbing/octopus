use async_trait::async_trait;
use httpmock::{Method::POST, MockServer};
use octopus_lib::db::repository::Repository;
use octopus_lib::runtime::RuntimeServices;
use octopus_lib::settings::credentials::{CredentialError, CredentialKey, CredentialStore};
use octopus_lib::settings::{
    get_settings, resolve_download_directory, save_download_settings, save_mirror_settings,
    save_network_settings, save_translation_settings, test_ai_translation, AiHeaderInput,
    AiProfileInput, AiTranslationTestError, AiTranslationTestResult, CredentialStatus,
    MirrorSetting, MirrorSettingInput, SaveDownloadSettingsRequest, SaveMirrorSettingsRequest,
    SaveNetworkSettingsRequest, SaveTranslationSettingsRequest, SettingsError, SettingsRecord,
    SettingsView, TestAiTranslationRequest, TranslationMode, TranslationProviderId,
    TranslationProviderInput, TranslationProviderRecord,
};
use octopus_lib::translation::provider::{TranslationError, TranslationRequest};
use sqlx::{Connection, Row, SqliteConnection};
use serde_json::json;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;
use tokio::sync::{oneshot, Mutex as AsyncMutex, RwLock};

const PROFILE_ONE_ID: &str = "11111111-1111-4111-8111-111111111111";
const PROFILE_TWO_ID: &str = "22222222-2222-4222-8222-222222222222";
const HEADER_ONE_ID: &str = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const HEADER_TWO_ID: &str = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

#[tokio::test]
async fn migrations_create_singleton_defaults_builtin_mirror_and_four_provider_rows() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("octopus.sqlite");
    let repo = Repository::new_file(&path).await.unwrap();

    let settings = repo.get_settings().await.unwrap();
    assert_eq!(sqlite_singleton_row_count(&path).await, 1);

    assert_eq!(settings.proxy_url, None);
    assert_eq!(
        settings.mirrors,
        vec![MirrorSetting {
            id: "builtin-github-accelerator".into(),
            name: "GitHub 加速".into(),
            url_template: "https://gh-proxy.com/{url}".into(),
            enabled: true,
            sort_order: 0,
        }]
    );
    assert_eq!(settings.download_directory, None);
    assert_eq!(sqlite_download_directory(&path).await, None);
    assert_eq!(
        settings.active_translation_provider,
        TranslationProviderId::LibreTranslate
    );
    assert_eq!(
        settings
            .translation_providers
            .iter()
            .map(|provider| provider.provider_id)
            .collect::<Vec<_>>(),
        vec![
            TranslationProviderId::LibreTranslate,
            TranslationProviderId::Baidu,
            TranslationProviderId::Google,
            TranslationProviderId::Microsoft,
        ]
    );
    let libre = settings
        .translation_providers
        .iter()
        .find(|provider| provider.provider_id == TranslationProviderId::LibreTranslate)
        .unwrap();
    assert_eq!(libre.endpoint.as_deref(), Some("https://libretranslate.com"));
    assert!(settings.translation_providers.iter().skip(1).all(|provider| {
        provider.endpoint.is_none()
            && provider.app_id.is_none()
            && provider.project_id.is_none()
            && provider.region.is_none()
    }));
}

#[tokio::test]
async fn settings_survive_closing_and_reopening_a_file_database_with_mirror_order_intact() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("octopus.sqlite");
    let expected = record(
        Some("http://proxy.example:8080"),
        vec![
            mirror("second", "Second", "https://two.example/{url}", true, 0),
            mirror("first", "First", "https://one.example/{url}", false, 1),
        ],
        TranslationProviderId::Microsoft,
    );

    {
        let repo = Repository::new_file(&path).await.unwrap();
        repo.persist_settings(&expected).await.unwrap();
    }

    let reopened = Repository::new_file(&path).await.unwrap();
    let actual = reopened.get_settings().await.unwrap();
    assert_record_matches(&actual, &expected);
    assert_eq!(
        actual
            .mirrors
            .iter()
            .map(|mirror| mirror.name.as_str())
            .collect::<Vec<_>>(),
        vec!["Second", "First"]
    );
}

#[tokio::test]
async fn download_directory_survives_persisting_and_reopening_a_file_database() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("octopus.sqlite");
    let mut expected = SettingsRecord::default();
    expected.download_directory = Some("D:/Octopus Downloads".into());

    {
        let repo = Repository::new_file(&path).await.unwrap();
        repo.persist_settings(&expected).await.unwrap();
    }

    let reopened = Repository::new_file(&path).await.unwrap();
    assert_record_matches(&reopened.get_settings().await.unwrap(), &expected);
}


#[tokio::test]
async fn network_save_changes_only_proxy_and_returns_complete_view() {
    let harness = Harness::new().await;
    harness.store.seed(TranslationProviderId::Baidu, "network-baidu-secret");
    harness.store.seed(TranslationProviderId::Microsoft, "network-microsoft-secret");
    let initial = record(
        Some("http://old-proxy.example:8080"),
        vec![mirror("m1", "Primary", "https://mirror.example/{url}", true, 0)],
        TranslationProviderId::LibreTranslate,
    );
    install_record(&harness, &initial).await;

    let view = harness
        .save_network(SaveNetworkSettingsRequest {
            proxy_url: Some("https://new-proxy.example:8443".into()),
        })
        .await
        .unwrap();
    let saved = harness.repo.get_settings().await.unwrap();
    assert_eq!(saved.download_directory, initial.download_directory);

    assert_eq!(saved.proxy_url.as_deref(), Some("https://new-proxy.example:8443"));
    assert_eq!(saved.mirrors, initial.mirrors);
    assert_eq!(saved.active_translation_provider, initial.active_translation_provider);
    assert_eq!(saved.translation_providers, initial.translation_providers);
    assert_canonical_view(
        &view,
        &saved,
        [
            (TranslationProviderId::LibreTranslate, CredentialStatus::Missing),
            (TranslationProviderId::Baidu, CredentialStatus::Configured),
            (TranslationProviderId::Google, CredentialStatus::Missing),
            (TranslationProviderId::Microsoft, CredentialStatus::Configured),
        ],
    );
}

#[tokio::test]
async fn mirror_save_changes_only_mirrors_and_preserves_proxy_and_translation() {
    let harness = Harness::new().await;
    harness.store.seed(TranslationProviderId::Google, "mirror-google-secret");
    let initial = record(
        Some("http://proxy.example:8080"),
        vec![],
        TranslationProviderId::LibreTranslate,
    );
    install_record(&harness, &initial).await;

    let view = harness
        .save_mirrors(SaveMirrorSettingsRequest {
            mirrors: vec![
                mirror_input(None, "Zeta", "https://zeta.example/{url}", true),
                mirror_input(None, "Alpha", "http://alpha.example/{url}", false),
            ],
        })
        .await
        .unwrap();
    let saved = harness.repo.get_settings().await.unwrap();
    assert_eq!(saved.download_directory, initial.download_directory);

    assert_eq!(saved.proxy_url, initial.proxy_url);
    assert_eq!(saved.active_translation_provider, initial.active_translation_provider);
    assert_eq!(saved.translation_providers, initial.translation_providers);
    assert_eq!(
        view.mirrors
            .iter()
            .map(|mirror| (mirror.name.as_str(), mirror.sort_order))
            .collect::<Vec<_>>(),
        vec![("Zeta", 0), ("Alpha", 1)]
    );
    assert_eq!(saved.mirrors, view.mirrors);
    assert_canonical_view(
        &view,
        &saved,
        [
            (TranslationProviderId::LibreTranslate, CredentialStatus::Missing),
            (TranslationProviderId::Baidu, CredentialStatus::Missing),
            (TranslationProviderId::Google, CredentialStatus::Configured),
            (TranslationProviderId::Microsoft, CredentialStatus::Missing),
        ],
    );
}

#[tokio::test]
async fn translation_save_changes_only_translation_and_preserves_network() {
    let harness = Harness::new().await;
    harness.store.seed(TranslationProviderId::Google, "translation-google-secret");
    let initial = record(
        Some("http://proxy.example:8080"),
        vec![mirror("m1", "Primary", "https://mirror.example/{url}", true, 0)],
        TranslationProviderId::LibreTranslate,
    );
    install_record(&harness, &initial).await;
    let mut providers = provider_inputs();
    let baidu = provider_mut(&mut providers, TranslationProviderId::Baidu);
    baidu.app_id = Some("baidu-app".into());
    baidu.credential = Some("secret".into());

    let view = harness
        .save_translation(SaveTranslationSettingsRequest {
            translation_mode: TranslationMode::Provider,
            active_ai_profile_id: None,
            ai_profiles: Vec::new(),
            active_translation_provider: TranslationProviderId::Baidu,
            translation_providers: providers,
        })
        .await
        .unwrap();
    let saved = harness.repo.get_settings().await.unwrap();
    assert_eq!(saved.download_directory, initial.download_directory);

    assert_eq!(saved.proxy_url, initial.proxy_url);
    assert_eq!(saved.mirrors, initial.mirrors);
    assert_eq!(saved.active_translation_provider, TranslationProviderId::Baidu);
    assert_eq!(view.proxy_url, initial.proxy_url);
    assert_eq!(view.mirrors, initial.mirrors);
    assert_eq!(harness.store.value(&CredentialKey::Provider(TranslationProviderId::Baidu)).as_deref(), Some("secret"));
    assert_canonical_view(
        &view,
        &saved,
        [
            (TranslationProviderId::LibreTranslate, CredentialStatus::Missing),
            (TranslationProviderId::Baidu, CredentialStatus::Configured),
            (TranslationProviderId::Google, CredentialStatus::Configured),
            (TranslationProviderId::Microsoft, CredentialStatus::Missing),
        ],
    );
}

#[tokio::test]
async fn download_save_changes_only_directory_and_returns_complete_view() {
    let harness = Harness::new().await;
    harness.store.seed(TranslationProviderId::Google, "download-google-secret");
    let initial = record(
        Some("http://proxy.example:8080"),
        vec![mirror("m1", "Primary", "https://mirror.example/{url}", true, 0)],
        TranslationProviderId::LibreTranslate,
    );
    install_record(&harness, &initial).await;
    let selected = tempfile::tempdir().unwrap();
    let selected_with_dot = selected.path().join(".");
    let canonical = std::fs::canonicalize(selected.path()).unwrap();

    let view = harness
        .save_download(SaveDownloadSettingsRequest {
            download_directory: selected_with_dot.to_string_lossy().into_owned(),
        })
        .await
        .unwrap();
    let saved = harness.repo.get_settings().await.unwrap();

    assert_eq!(saved.download_directory.as_deref(), canonical.to_str());
    assert_eq!(view.download_directory.as_deref(), canonical.to_str());
    assert_eq!(saved.proxy_url, initial.proxy_url);
    assert_eq!(saved.mirrors, initial.mirrors);
    assert_eq!(saved.active_translation_provider, initial.active_translation_provider);
    assert_eq!(saved.translation_providers, initial.translation_providers);
    assert_canonical_view(
        &view,
        &saved,
        [
            (TranslationProviderId::LibreTranslate, CredentialStatus::Missing),
            (TranslationProviderId::Baidu, CredentialStatus::Missing),
            (TranslationProviderId::Google, CredentialStatus::Configured),
            (TranslationProviderId::Microsoft, CredentialStatus::Missing),
        ],
    );
}

#[test]
fn save_download_resolves_configured_or_system_directory_without_persisting_fallback() {
    let configured = std::path::Path::new("C:/Configured Downloads");
    let system = std::path::Path::new("C:/System Downloads");

    assert_eq!(
        resolve_download_directory(Some(configured.to_string_lossy().as_ref()), Some(system)).unwrap(),
        configured
    );
    assert_eq!(resolve_download_directory(None, Some(system)).unwrap(), system);
    let error = resolve_download_directory(None, None).unwrap_err();
    assert_eq!(error.code(), "download_directory_unavailable");
}

#[tokio::test]
async fn save_download_rejects_files_and_missing_directories_without_mutation() {
    let harness = Harness::new().await;
    let initial = harness.repo.get_settings().await.unwrap();
    let root = tempfile::tempdir().unwrap();
    let file = root.path().join("not-a-directory");
    std::fs::write(&file, b"sentinel").unwrap();
    let missing = root.path().join("missing");

    for invalid in [&file, &missing] {
        let error = harness
            .save_download(SaveDownloadSettingsRequest {
                download_directory: invalid.to_string_lossy().into_owned(),
            })
            .await
            .expect_err("invalid download directory must be rejected");

        assert_eq!(error.code(), "invalid_settings");
        assert_eq!(harness.repo.get_settings().await.unwrap(), initial);
    }
}


#[tokio::test]
async fn ai_translation_save_round_trips_secret_statuses_without_plaintext() {
    let harness = Harness::new().await;
    let request = ai_translation_request(PROFILE_ONE_ID, HEADER_ONE_ID);

    let view = harness.save_translation(request).await.unwrap();
    let stored = harness.repo.get_settings().await.unwrap();

    assert_eq!(stored.translation_mode, TranslationMode::Ai);
    assert_eq!(stored.active_ai_profile_id.as_deref(), Some(PROFILE_ONE_ID));
    assert_eq!(stored.ai_profiles[0].name, "Primary AI");
    assert_eq!(stored.ai_profiles[0].base_url, "https://api.example.com/v1");
    assert_eq!(stored.ai_profiles[0].model, "gpt-4.1-mini");
    assert_eq!(view.ai_profiles[0].api_key_status, CredentialStatus::Configured);
    assert_eq!(view.ai_profiles[0].headers[0].value_status, CredentialStatus::Configured);
    assert_eq!(
        harness
            .store
            .value(&CredentialKey::AiApiKey(PROFILE_ONE_ID.into()))
            .as_deref(),
        Some("ai-secret")
    );
    assert_eq!(
        harness
            .store
            .value(&CredentialKey::AiHeaderValue {
                profile_id: PROFILE_ONE_ID.into(),
                header_id: HEADER_ONE_ID.into(),
            })
            .as_deref(),
        Some("header-secret")
    );
    let response = serde_json::to_string(&view).unwrap();
    assert!(!response.contains("ai-secret"));
    assert!(!response.contains("header-secret"));
}

#[tokio::test]
async fn clearing_a_saved_ai_header_removes_metadata_secret_and_runtime_header_and_resaves_cleanly() {
    let server = MockServer::start_async().await;
    let stale_header = server
        .mock_async(|when, then| {
            when.method(POST)
                .path("/v1/chat/completions")
                .header("x-workspace", "header-secret");
            then.status(500);
        })
        .await;
    let without_header = server
        .mock_async(|when, then| {
            when.method(POST).path("/v1/chat/completions");
            then.status(200).json_body(json!({
                "choices": [{ "message": { "content": "header removed" } }]
            }));
        })
        .await;
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("octopus.sqlite");
    let repo = Repository::new_file(&path).await.unwrap();
    let harness = Harness {
        runtime: runtime(&repo).await,
        repo,
        store: Arc::new(MemoryCredentialStore::default()),
        save_lock: Arc::new(AsyncMutex::new(())),
    };
    let mut configured = ai_translation_request(PROFILE_ONE_ID, HEADER_ONE_ID);
    configured.ai_profiles[0].base_url = format!("{}/v1", server.base_url());
    harness.save_translation(configured).await.unwrap();
    let mut connection = SqliteConnection::connect(&format!("sqlite:{}", path.display()))
        .await
        .unwrap();
    let configured_rows: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM ai_translation_headers WHERE profile_id=? AND id=?",
    )
    .bind(PROFILE_ONE_ID)
    .bind(HEADER_ONE_ID)
    .fetch_one(&mut connection)
    .await
    .unwrap();
    assert_eq!(configured_rows, 1);

    let view = harness
        .save_translation(clear_header_request(&format!("{}/v1", server.base_url())))
        .await
        .unwrap();
    let canonical = harness.get_settings().await.unwrap();
    let stored = harness.repo.get_settings().await.unwrap();

    assert!(view.ai_profiles[0].headers.is_empty());
    assert!(canonical.ai_profiles[0].headers.is_empty());
    assert!(stored.ai_profiles[0].headers.is_empty());
    let remaining_rows: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM ai_translation_headers WHERE profile_id=? AND id=?",
    )
    .bind(PROFILE_ONE_ID)
    .bind(HEADER_ONE_ID)
    .fetch_one(&mut connection)
    .await
    .unwrap();
    assert_eq!(remaining_rows, 0);
    assert_eq!(
        harness.store.value(&CredentialKey::AiHeaderValue {
            profile_id: PROFILE_ONE_ID.into(),
            header_id: HEADER_ONE_ID.into(),
        }),
        None
    );

    let provider = { harness.runtime.read().await.translation_registry().active_provider() };
    let result = provider
        .translate(TranslationRequest {
            target_language: "zh-CN",
            title: None,
            body: "release notes",
        })
        .await
        .unwrap();
    assert_eq!(result.translated_body, "header removed");
    stale_header.assert_hits_async(0).await;
    without_header.assert_hits_async(1).await;

    let resaved = harness
        .save_translation(translation_request_from_view(&canonical))
        .await
        .expect("the canonical state must be valid for a subsequent save");
    assert!(resaved.ai_profiles[0].headers.is_empty());
}

#[tokio::test]
async fn failed_header_credential_deletion_preserves_metadata_secret_and_runtime() {
    let server = MockServer::start_async().await;
    let credentialed_request = server
        .mock_async(|when, then| {
            when.method(POST)
                .path("/v1/chat/completions")
                .header("x-workspace", "header-secret");
            then.status(200).json_body(json!({
                "choices": [{ "message": { "content": "old runtime" } }]
            }));
        })
        .await;
    let harness = Harness::new().await;
    let mut configured = ai_translation_request(PROFILE_ONE_ID, HEADER_ONE_ID);
    configured.ai_profiles[0].base_url = format!("{}/v1", server.base_url());
    harness.save_translation(configured).await.unwrap();
    harness.store.fail_on_operation(1);

    let error = harness
        .save_translation(clear_header_request(&format!("{}/v1", server.base_url())))
        .await
        .expect_err("the injected credential deletion failure must reject the clear");

    assert_eq!(error.code(), "settings_save_failed");
    assert_eq!(harness.repo.get_settings().await.unwrap().ai_profiles[0].headers.len(), 1);
    assert_eq!(
        harness
            .store
            .value(&CredentialKey::AiHeaderValue {
                profile_id: PROFILE_ONE_ID.into(),
                header_id: HEADER_ONE_ID.into(),
            })
            .as_deref(),
        Some("header-secret")
    );
    let provider = { harness.runtime.read().await.translation_registry().active_provider() };
    let result = provider
        .translate(TranslationRequest {
            target_language: "zh-CN",
            title: None,
            body: "release notes",
        })
        .await
        .unwrap();
    assert_eq!(result.translated_body, "old runtime");
    credentialed_request.assert_hits_async(1).await;
}

#[tokio::test]
async fn failed_database_save_after_header_clear_restores_metadata_secret_and_runtime() {
    let server = MockServer::start_async().await;
    let credentialed_request = server
        .mock_async(|when, then| {
            when.method(POST)
                .path("/v1/chat/completions")
                .header("x-workspace", "header-secret");
            then.status(200).json_body(json!({
                "choices": [{ "message": { "content": "old runtime" } }]
            }));
        })
        .await;
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("octopus.sqlite");
    let repo = Repository::new_file(&path).await.unwrap();
    let harness = Harness {
        runtime: runtime(&repo).await,
        repo,
        store: Arc::new(MemoryCredentialStore::default()),
        save_lock: Arc::new(AsyncMutex::new(())),
    };
    let mut configured = ai_translation_request(PROFILE_ONE_ID, HEADER_ONE_ID);
    configured.ai_profiles[0].base_url = format!("{}/v1", server.base_url());
    harness.save_translation(configured).await.unwrap();
    let mut connection = SqliteConnection::connect(&format!("sqlite:{}", path.display()))
        .await
        .unwrap();
    sqlx::query(
        "CREATE TRIGGER fail_header_clear BEFORE UPDATE ON app_settings BEGIN SELECT RAISE(FAIL, 'injected header clear failure'); END",
    )
    .execute(&mut connection)
    .await
    .unwrap();
    harness.store.reset_operation_count();

    let error = harness
        .save_translation(clear_header_request(&format!("{}/v1", server.base_url())))
        .await
        .expect_err("the injected database failure must reject the clear");

    assert_eq!(error.code(), "settings_save_failed");
    assert_eq!(harness.store.operation_count(), 2);
    assert_eq!(harness.repo.get_settings().await.unwrap().ai_profiles[0].headers.len(), 1);
    let remaining_rows: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM ai_translation_headers WHERE profile_id=? AND id=?",
    )
    .bind(PROFILE_ONE_ID)
    .bind(HEADER_ONE_ID)
    .fetch_one(&mut connection)
    .await
    .unwrap();
    assert_eq!(remaining_rows, 1);
    assert_eq!(
        harness
            .store
            .value(&CredentialKey::AiHeaderValue {
                profile_id: PROFILE_ONE_ID.into(),
                header_id: HEADER_ONE_ID.into(),
            })
            .as_deref(),
        Some("header-secret")
    );
    let provider = { harness.runtime.read().await.translation_registry().active_provider() };
    let result = provider
        .translate(TranslationRequest {
            target_language: "zh-CN",
            title: None,
            body: "release notes",
        })
        .await
        .unwrap();
    assert_eq!(result.translated_body, "old runtime");
    credentialed_request.assert_hits_async(1).await;
}

#[tokio::test]
async fn ai_translation_validation_rejects_invalid_profiles_headers_and_active_selection_atomically() {
    let mut cases = Vec::new();

    let mut request = ai_translation_request(PROFILE_ONE_ID, HEADER_ONE_ID);
    let mut duplicate = request.ai_profiles[0].clone();
    duplicate.id = PROFILE_TWO_ID.into();
    duplicate.name = "Primary AI ".into();
    request.ai_profiles.push(duplicate);
    cases.push(("duplicate profile name", request));

    let mut request = ai_translation_request("not-a-uuid", HEADER_ONE_ID);
    request.active_ai_profile_id = Some("not-a-uuid".into());
    cases.push(("invalid profile ID", request));

    let request = ai_translation_request(PROFILE_ONE_ID, "not-a-uuid");
    cases.push(("invalid header ID", request));

    for (case, base_url) in [
        ("invalid URL", "not a URL"),
        ("unsupported URL scheme", "ftp://api.example.com/v1"),
        ("URL username", "https://user@api.example.com/v1"),
        ("URL password", "https://user:secret@api.example.com/v1"),
        ("URL query", "https://example.test/v1?tenant=x"),
        ("URL fragment", "https://example.test/v1#fragment"),
    ] {
        let mut request = ai_translation_request(PROFILE_ONE_ID, HEADER_ONE_ID);
        request.ai_profiles[0].base_url = base_url.into();
        cases.push((case, request));
    }

    let mut request = ai_translation_request(PROFILE_ONE_ID, HEADER_ONE_ID);
    request.ai_profiles[0].headers[0].name = "bad header".into();
    cases.push(("invalid header name", request));

    let mut request = ai_translation_request(PROFILE_ONE_ID, HEADER_ONE_ID);
    request.ai_profiles[0].headers[0].value = Some("bad\nvalue".into());
    cases.push(("invalid header value", request));

    let mut request = ai_translation_request(PROFILE_ONE_ID, HEADER_ONE_ID);
    request.ai_profiles[0].headers.push(AiHeaderInput {
        id: HEADER_TWO_ID.into(),
        name: "x-workspace".into(),
        value: Some("duplicate".into()),
        clear_value: false,
    });
    cases.push(("duplicate header name", request));

    for protected in ["Host", "Content-Length", "Content-Type"] {
        let mut request = ai_translation_request(PROFILE_ONE_ID, HEADER_ONE_ID);
        request.ai_profiles[0].headers[0].name = protected.into();
        cases.push((protected, request));
    }

    let mut request = ai_translation_request(PROFILE_ONE_ID, HEADER_ONE_ID);
    request.active_ai_profile_id = None;
    cases.push(("AI mode without an active profile", request));

    let mut request = ai_translation_request(PROFILE_ONE_ID, HEADER_ONE_ID);
    request.active_ai_profile_id = Some(PROFILE_TWO_ID.into());
    cases.push(("AI mode with an unknown active profile", request));

    for (case, request) in cases {
        let harness = Harness::new().await;
        let before = harness.repo.get_settings().await.unwrap();
        let before_runtime = harness.runtime_snapshot().await;
        let before_credentials = harness.store.snapshot();

        let error = harness.save_translation(request).await.expect_err(case);

        assert_eq!(error.code(), "invalid_settings", "{case}: {error}");
        assert_record_matches(&harness.repo.get_settings().await.unwrap(), &before);
        assert_eq!(harness.runtime_snapshot().await, before_runtime, "{case}");
        assert_eq!(harness.store.snapshot(), before_credentials, "{case}");
        assert_eq!(harness.store.operation_count(), 0, "{case}");
    }
}

#[tokio::test]
async fn switching_to_provider_mode_allows_clearing_the_active_ai_profile() {
    let harness = Harness::new().await;
    harness
        .save_translation(ai_translation_request(PROFILE_ONE_ID, HEADER_ONE_ID))
        .await
        .unwrap();
    let mut request = ai_translation_request(PROFILE_ONE_ID, HEADER_ONE_ID);
    request.translation_mode = TranslationMode::Provider;
    request.active_ai_profile_id = None;
    request.ai_profiles[0].api_key = None;
    request.ai_profiles[0].headers[0].value = None;

    let view = harness.save_translation(request).await.unwrap();

    assert_eq!(view.translation_mode, TranslationMode::Provider);
    assert_eq!(view.active_ai_profile_id, None);
    assert_eq!(view.ai_profiles[0].api_key_status, CredentialStatus::Configured);
    assert_eq!(harness.runtime_snapshot().await.2, "libretranslate");
}

#[tokio::test]
async fn deleting_an_ai_profile_removes_all_of_its_credentials() {
    let harness = Harness::new().await;
    harness
        .save_translation(ai_translation_request(PROFILE_ONE_ID, HEADER_ONE_ID))
        .await
        .unwrap();
    let request = traditional_translation_request(
        TranslationProviderId::LibreTranslate,
        provider_inputs(),
    );

    let view = harness.save_translation(request).await.unwrap();

    assert!(view.ai_profiles.is_empty());
    assert_eq!(
        harness.store.value(&CredentialKey::AiApiKey(PROFILE_ONE_ID.into())),
        None
    );
    assert_eq!(
        harness.store.value(&CredentialKey::AiHeaderValue {
            profile_id: PROFILE_ONE_ID.into(),
            header_id: HEADER_ONE_ID.into(),
        }),
        None
    );
}

#[tokio::test]
async fn ai_credential_store_failure_compensates_prior_changes_and_keeps_db_and_runtime_old() {
    let harness = Harness::new().await;
    harness
        .save_translation(ai_translation_request(PROFILE_ONE_ID, HEADER_ONE_ID))
        .await
        .unwrap();
    let before = harness.repo.get_settings().await.unwrap();
    let before_runtime = harness.runtime_snapshot().await;
    harness.store.fail_on_operation(3);

    let error = harness
        .save_translation(ai_translation_request(PROFILE_TWO_ID, HEADER_TWO_ID))
        .await
        .expect_err("the injected credential failure must reject the AI save");

    assert_eq!(error.code(), "settings_save_failed");
    assert_eq!(harness.store.operation_count(), 6);
    assert_ai_secrets_restored_after_failed_replacement(&harness);
    assert_record_matches(&harness.repo.get_settings().await.unwrap(), &before);
    assert_eq!(harness.runtime_snapshot().await, before_runtime);
}

#[tokio::test]
async fn mutating_credential_error_restores_attempted_and_prior_keys_db_and_live_runtime() {
    let server = MockServer::start_async().await;
    let credentialed_request = server
        .mock_async(|when, then| {
            when.method("POST")
                .path("/v1/chat/completions")
                .header("authorization", "Bearer ai-secret")
                .header("x-workspace", "header-secret");
            then.status(200).json_body(serde_json::json!({
                "choices": [{ "message": { "content": "restored runtime" } }]
            }));
        })
        .await;
    let harness = Harness::new().await;
    let mut initial_request = ai_translation_request(PROFILE_ONE_ID, HEADER_ONE_ID);
    initial_request.ai_profiles[0].base_url = format!("{}/v1", server.base_url());
    harness.save_translation(initial_request).await.unwrap();
    let before = harness.repo.get_settings().await.unwrap();
    harness.store.fail_after_change_on_operation(3);

    let error = harness
        .save_translation(ai_translation_request(PROFILE_TWO_ID, HEADER_TWO_ID))
        .await
        .expect_err("a mutation that reports an error must reject the save");

    assert_eq!(error.code(), "settings_save_failed");
    assert_eq!(harness.store.operation_count(), 6);
    assert_ai_secrets_restored_after_failed_replacement(&harness);
    assert_record_matches(&harness.repo.get_settings().await.unwrap(), &before);
    let provider = { harness.runtime.read().await.translation_registry().active_provider() };
    let result = provider
        .translate(TranslationRequest {
            target_language: "zh-CN",
            title: None,
            body: "release notes",
        })
        .await
        .unwrap();
    assert_eq!(result.translated_body, "restored runtime");
    credentialed_request.assert_async().await;
}

#[tokio::test]
async fn attempted_key_restoration_failure_reports_rollback_failed_and_restores_prior_keys() {
    let harness = Harness::new().await;
    harness
        .save_translation(ai_translation_request(PROFILE_ONE_ID, HEADER_ONE_ID))
        .await
        .unwrap();
    let before = harness.repo.get_settings().await.unwrap();
    let before_runtime = harness.runtime_snapshot().await;
    harness
        .store
        .fail_after_change_and_restoration_on_operations(3, 4);

    let error = harness
        .save_translation(ai_translation_request(PROFILE_TWO_ID, HEADER_TWO_ID))
        .await
        .expect_err("failed restoration of the attempted key must reject the save");

    assert_eq!(error.code(), "settings_rollback_failed");
    assert_eq!(harness.store.operation_count(), 6, "all prior keys must still be restored");
    assert_eq!(
        harness
            .store
            .value(&CredentialKey::AiApiKey(PROFILE_ONE_ID.into()))
            .as_deref(),
        Some("ai-secret")
    );
    assert_eq!(
        harness
            .store
            .value(&CredentialKey::AiHeaderValue {
                profile_id: PROFILE_ONE_ID.into(),
                header_id: HEADER_ONE_ID.into(),
            })
            .as_deref(),
        Some("header-secret")
    );
    assert_eq!(
        harness
            .store
            .value(&CredentialKey::AiApiKey(PROFILE_TWO_ID.into()))
            .as_deref(),
        Some("ai-secret"),
        "the injected restoration failure leaves only the attempted key unrestored"
    );
    assert_record_matches(&harness.repo.get_settings().await.unwrap(), &before);
    assert_eq!(harness.runtime_snapshot().await, before_runtime);
}

#[tokio::test]
async fn ai_database_failure_compensates_all_credentials_and_keeps_old_runtime() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("octopus.sqlite");
    let repo = Repository::new_file(&path).await.unwrap();
    let harness = Harness {
        runtime: runtime(&repo).await,
        repo,
        store: Arc::new(MemoryCredentialStore::default()),
        save_lock: Arc::new(AsyncMutex::new(())),
    };
    harness
        .save_translation(ai_translation_request(PROFILE_ONE_ID, HEADER_ONE_ID))
        .await
        .unwrap();
    let before = harness.repo.get_settings().await.unwrap();
    let before_runtime = harness.runtime_snapshot().await;
    let mut connection = SqliteConnection::connect(&format!("sqlite:{}", path.display()))
        .await
        .unwrap();
    sqlx::query(
        "CREATE TRIGGER fail_ai_settings_save BEFORE UPDATE ON app_settings BEGIN SELECT RAISE(FAIL, 'injected AI settings save failure'); END",
    )
    .execute(&mut connection)
    .await
    .unwrap();
    harness.store.reset_operation_count();

    let error = harness
        .save_translation(ai_translation_request(PROFILE_TWO_ID, HEADER_TWO_ID))
        .await
        .expect_err("the injected database failure must reject the AI save");

    assert_eq!(error.code(), "settings_save_failed");
    assert_eq!(harness.store.operation_count(), 8);
    assert_ai_secrets_restored_after_failed_replacement(&harness);
    assert_record_matches(&harness.repo.get_settings().await.unwrap(), &before);
    assert_eq!(harness.runtime_snapshot().await, before_runtime);
}

#[tokio::test]
async fn ai_translation_secrets_never_reach_sqlite_or_settings_response() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("octopus.sqlite");
    let repo = Repository::new_file(&path).await.unwrap();
    let harness = Harness {
        runtime: runtime(&repo).await,
        repo,
        store: Arc::new(MemoryCredentialStore::default()),
        save_lock: Arc::new(AsyncMutex::new(())),
    };

    let view = harness
        .save_translation(ai_translation_request(PROFILE_ONE_ID, HEADER_ONE_ID))
        .await
        .unwrap();

    let response = serde_json::to_string(&view).unwrap();
    assert!(!response.contains("ai-secret"));
    assert!(!response.contains("header-secret"));
    drop(harness);
    for entry in std::fs::read_dir(temp.path()).unwrap() {
        let entry = entry.unwrap();
        if entry.file_type().unwrap().is_file() {
            let bytes = std::fs::read(entry.path()).unwrap();
            for secret in ["ai-secret", "header-secret"] {
                assert!(
                    !bytes.windows(secret.len()).any(|window| window == secret.as_bytes()),
                    "AI credential leaked into {}",
                    entry.path().display()
                );
            }
        }
    }
}

#[tokio::test]
async fn mirror_download_clients_bypass_the_configured_canonical_proxy() {
    let target = MockServer::start_async().await;
    let proxy = MockServer::start_async().await;
    let direct = target
        .mock_async(|when, then| {
            when.method("GET").path("/asset.zip");
            then.status(200).body("direct mirror");
        })
        .await;
    let proxied = proxy
        .mock_async(|when, then| {
            when.method("GET");
            then.status(502).body("canonical proxy");
        })
        .await;
    let settings = record(
        Some(&proxy.base_url()),
        vec![mirror(
            "mirror",
            "Direct",
            &format!("{}/{{url}}", target.base_url()),
            true,
            0,
        )],
        TranslationProviderId::LibreTranslate,
    );
    let runtime = RuntimeServices::for_tests(&settings).unwrap();

    let response = runtime.network().mirrors[0]
        .client
        .get(format!("{}/asset.zip", target.base_url()))
        .send()
        .await
        .unwrap();

    assert_eq!(response.status(), 200);
    assert_eq!(response.text().await.unwrap(), "direct mirror");
    direct.assert_hits_async(1).await;
    proxied.assert_hits_async(0).await;
}

#[tokio::test]
async fn repository_reconciliation_accepts_a_legal_name_that_looks_like_another_rows_temporary_name() {
    let repo = Repository::new_in_memory().await.unwrap();
    repo.persist_settings(&record(
        None,
        vec![
            mirror("first", "First", "https://first.example/{url}", true, 0),
            mirror("other_id", "Other", "https://other.example/{url}", true, 1),
        ],
        TranslationProviderId::LibreTranslate,
    ))
    .await
    .unwrap();
    let expected_name = "__octopus_pending__other_id";

    repo.persist_settings(&record(
        None,
        vec![
            mirror("first", expected_name, "https://first.example/{url}", true, 0),
            mirror("other_id", "Renamed", "https://other.example/{url}", true, 1),
        ],
        TranslationProviderId::LibreTranslate,
    ))
    .await
    .unwrap();

    let saved = repo.get_settings().await.unwrap();
    assert_eq!(saved.mirrors[0].name, expected_name);
    assert_eq!(saved.mirrors[1].name, "Renamed");
}

#[tokio::test]
async fn mirror_validation_rejects_ambiguous_names_placeholders_and_schemes_without_mutation() {
    let cases = [
        (
            "trimmed case-insensitive duplicate name",
            vec![
                mirror_input(None, " Primary ", "https://one.example/{url}", true),
                mirror_input(None, "primary", "https://two.example/{url}", true),
            ],
        ),
        (
            "duplicate supplied mirror id",
            vec![
                mirror_input(Some("same-id"), "One", "https://one.example/{url}", true),
                mirror_input(Some("same-id"), "Two", "https://two.example/{url}", true),
            ],
        ),
        (
            "missing placeholder",
            vec![mirror_input(None, "Primary", "https://mirror.example/download", true)],
        ),
        (
            "duplicate placeholder",
            vec![mirror_input(
                None,
                "Primary",
                "https://mirror.example/{url}/{url}",
                true,
            )],
        ),
        (
            "unsupported scheme",
            vec![mirror_input(None, "Primary", "ftp://mirror.example/{url}", true)],
        ),
    ];

    for (case, mirrors) in cases {
        let harness = Harness::new().await;
        let before = harness.repo.get_settings().await.unwrap();
        let before_runtime = harness.runtime_snapshot().await;

        let error = harness
            .save_mirrors(SaveMirrorSettingsRequest { mirrors })
            .await
            .expect_err(case);

        assert!(error.to_string().to_lowercase().contains("mirror"), "{case}: {error}");
        assert_record_matches(&harness.repo.get_settings().await.unwrap(), &before);
        assert_eq!(harness.runtime_snapshot().await, before_runtime, "{case}");
    }
}

#[tokio::test]
async fn reserved_original_mirror_id_is_rejected_without_mutating_database_or_runtime() {
    let harness = Harness::new().await;
    let before = harness.repo.get_settings().await.unwrap();
    let before_runtime = harness.runtime_snapshot().await;

    let error = harness
        .save_mirrors(SaveMirrorSettingsRequest {
            mirrors: vec![mirror_input(
                Some("original"),
                "Reserved collision",
                "https://mirror.example/{url}",
                true,
            )],
        })
        .await
        .expect_err("the canonical source ID must be reserved");

    assert!(
        error.to_string().to_lowercase().contains("mirror")
            && error.to_string().to_lowercase().contains("original"),
        "unexpected error: {error}",
    );
    assert_record_matches(&harness.repo.get_settings().await.unwrap(), &before);
    assert_eq!(harness.runtime_snapshot().await, before_runtime);
}

#[tokio::test]
async fn credentials_are_returned_only_as_status_and_never_written_to_sqlite() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("octopus.sqlite");
    let repo = Repository::new_file(&path).await.unwrap();
    let store = Arc::new(MemoryCredentialStore::default());
    let runtime = runtime(&repo).await;
    let lock = Arc::new(AsyncMutex::new(()));
    let secret = "SECRET-that-must-never-enter-sqlite-or-response";
    let mut providers = provider_inputs();
    let baidu = provider_mut(&mut providers, TranslationProviderId::Baidu);
    baidu.app_id = Some("app-id".into());
    baidu.credential = Some(secret.into());

    let response = save_translation_settings(
        &repo,
        &runtime,
        &store,
        &lock,
        SaveTranslationSettingsRequest {
            translation_mode: TranslationMode::Provider,
            active_ai_profile_id: None,
            ai_profiles: Vec::new(),
            active_translation_provider: TranslationProviderId::Baidu,
            translation_providers: providers,
        },
    )
    .await
    .unwrap();

    let baidu = response
        .translation_providers
        .iter()
        .find(|provider| provider.provider_id == TranslationProviderId::Baidu)
        .unwrap();
    assert_eq!(baidu.credential_status, CredentialStatus::Configured);
    let json = serde_json::to_value(&response).unwrap();
    assert!(!json.to_string().contains(secret));
    for provider in json["translationProviders"].as_array().unwrap() {
        assert!(provider.get("credential").is_none());
        assert!(provider.get("clearCredential").is_none());
    }
    drop(runtime);
    drop(repo);

    for entry in std::fs::read_dir(temp.path()).unwrap() {
        let entry = entry.unwrap();
        if entry.file_type().unwrap().is_file() {
            let bytes = std::fs::read(entry.path()).unwrap();
            assert!(
                !bytes.windows(secret.len()).any(|window| window == secret.as_bytes()),
                "credential leaked into {}",
                entry.path().display()
            );
        }
    }
}

#[tokio::test]
async fn failure_on_nth_credential_operation_compensates_prior_changes_and_keeps_db_and_runtime_old() {
    let harness = Harness::new().await;
    harness.store.seed(TranslationProviderId::Baidu, "old-baidu");
    harness.store.seed(TranslationProviderId::Google, "old-google");
    let before = harness.repo.get_settings().await.unwrap();
    let before_runtime = harness.runtime_snapshot().await;
    harness.store.fail_on_operation(3);
    let mut providers = provider_inputs();
    let baidu = provider_mut(&mut providers, TranslationProviderId::Baidu);
    baidu.app_id = Some("baidu-app".into());
    baidu.credential = Some("new-baidu".into());
    provider_mut(&mut providers, TranslationProviderId::Google).clear_credential = true;
    provider_mut(&mut providers, TranslationProviderId::Microsoft).credential = Some("new-ms".into());

    harness
        .save_translation(SaveTranslationSettingsRequest {
            translation_mode: TranslationMode::Provider,
            active_ai_profile_id: None,
            ai_profiles: Vec::new(),
            active_translation_provider: TranslationProviderId::Baidu,
            translation_providers: providers,
        })
        .await
        .unwrap_err();

    assert_eq!(harness.store.value(&CredentialKey::Provider(TranslationProviderId::Baidu)).as_deref(), Some("old-baidu"));
    assert_eq!(harness.store.value(&CredentialKey::Provider(TranslationProviderId::Google)).as_deref(), Some("old-google"));
    assert_eq!(harness.store.value(&CredentialKey::Provider(TranslationProviderId::Microsoft)), None);
    assert_record_matches(&harness.repo.get_settings().await.unwrap(), &before);
    assert_eq!(harness.runtime_snapshot().await, before_runtime);
}

#[tokio::test]
async fn translation_database_failure_compensates_credential_and_keeps_db_and_runtime_old() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("octopus.sqlite");
    let repo = Repository::new_file(&path).await.unwrap();
    let harness = Harness {
        runtime: runtime(&repo).await,
        repo,
        store: Arc::new(MemoryCredentialStore::default()),
        save_lock: Arc::new(AsyncMutex::new(())),
    };
    let initial = record(
        Some("http://old-proxy.example:8080"),
        vec![mirror("old", "Old", "https://old.example/{url}", true, 0)],
        TranslationProviderId::LibreTranslate,
    );
    install_record(&harness, &initial).await;
    harness.store.seed(TranslationProviderId::Baidu, "old-baidu");
    let before = harness.repo.get_settings().await.unwrap();
    let before_runtime = harness.runtime_snapshot().await;
    let mut connection = SqliteConnection::connect(&format!("sqlite:{}", path.display()))
        .await
        .unwrap();
    sqlx::query(
        "CREATE TRIGGER fail_settings_save BEFORE UPDATE ON app_settings BEGIN SELECT RAISE(FAIL, 'injected settings save failure'); END",
    )
    .execute(&mut connection)
    .await
    .unwrap();
    let mut providers = provider_inputs();
    let baidu = provider_mut(&mut providers, TranslationProviderId::Baidu);
    baidu.app_id = Some("new-baidu-app".into());
    baidu.credential = Some("new-baidu".into());

    let error = harness
        .save_translation(SaveTranslationSettingsRequest {
            translation_mode: TranslationMode::Provider,
            active_ai_profile_id: None,
            ai_profiles: Vec::new(),
            active_translation_provider: TranslationProviderId::Baidu,
            translation_providers: providers,
        })
        .await
        .expect_err("the injected database failure must reject the translation save");

    assert_eq!(error.code(), "settings_save_failed");
    assert_eq!(
        harness.store.operation_count(),
        2,
        "the credential mutation and its compensation must both run"
    );
    assert_eq!(harness.store.value(&CredentialKey::Provider(TranslationProviderId::Baidu)).as_deref(), Some("old-baidu"));
    assert_record_matches(&harness.repo.get_settings().await.unwrap(), &before);
    assert_eq!(harness.runtime_snapshot().await, before_runtime);
}

#[tokio::test]
async fn rollback_continues_compensating_earlier_credentials_after_one_compensation_fails() {
    let harness = Harness::new().await;
    harness.store.seed(TranslationProviderId::Baidu, "old-baidu");
    harness.store.seed(TranslationProviderId::Google, "old-google");
    harness.store.fail_on_operations(3, 4);
    let mut providers = provider_inputs();
    provider_mut(&mut providers, TranslationProviderId::Baidu).credential = Some("new-baidu".into());
    provider_mut(&mut providers, TranslationProviderId::Google).clear_credential = true;
    provider_mut(&mut providers, TranslationProviderId::Microsoft).credential = Some("new-ms".into());

    harness
        .save_translation(SaveTranslationSettingsRequest {
            translation_mode: TranslationMode::Provider,
            active_ai_profile_id: None,
            ai_profiles: Vec::new(),
            active_translation_provider: TranslationProviderId::LibreTranslate,
            translation_providers: providers,
        })
        .await
        .unwrap_err();

    assert_eq!(harness.store.operation_count(), 6, "all compensations must be attempted");
    assert_eq!(
        harness.store.value(&CredentialKey::Provider(TranslationProviderId::Baidu)).as_deref(),
        Some("old-baidu"),
        "Baidu compensation runs even after the attempted-key compensation fails"
    );
    assert_eq!(
        harness.store.value(&CredentialKey::Provider(TranslationProviderId::Google)).as_deref(),
        Some("old-google"),
        "Google compensation runs even after the attempted-key compensation fails"
    );
    assert_eq!(harness.store.value(&CredentialKey::Provider(TranslationProviderId::Microsoft)), None);
}

#[tokio::test]
async fn all_category_saves_share_one_lock_and_merge_concurrent_updates() {
    let harness = Harness::new().await;
    let (credential_change_entered, resume_credential_change) = harness.store.pause_next_change();
    let mut providers = provider_inputs();
    let baidu = provider_mut(&mut providers, TranslationProviderId::Baidu);
    baidu.app_id = Some("shared-lock-app".into());
    baidu.credential = Some("shared-lock-secret".into());

    let translation = {
        let harness = harness.clone();
        tokio::spawn(async move {
            harness
                .save_translation(SaveTranslationSettingsRequest {
                    translation_mode: TranslationMode::Provider,
                    active_ai_profile_id: None,
                    ai_profiles: Vec::new(),
                    active_translation_provider: TranslationProviderId::Baidu,
                    translation_providers: providers,
                })
                .await
        })
    };
    credential_change_entered.await.unwrap();

    let network = {
        let harness = harness.clone();
        tokio::spawn(async move {
            harness
                .save_network(SaveNetworkSettingsRequest {
                    proxy_url: Some("http://merged-proxy.example:8080".into()),
                })
                .await
        })
    };
    let mirrors = {
        let harness = harness.clone();
        tokio::spawn(async move {
            harness
                .save_mirrors(SaveMirrorSettingsRequest {
                    mirrors: vec![mirror_input(
                        Some("merged"),
                        "Merged",
                        "https://merged.example/{url}",
                        true,
                    )],
                })
                .await
        })
    };
    tokio::task::yield_now().await;
    assert!(!network.is_finished());
    assert!(!mirrors.is_finished());
    resume_credential_change.send(()).unwrap();

    translation.await.unwrap().unwrap();
    network.await.unwrap().unwrap();
    mirrors.await.unwrap().unwrap();
    let saved = harness.repo.get_settings().await.unwrap();
    assert_eq!(saved.proxy_url.as_deref(), Some("http://merged-proxy.example:8080"));
    assert_eq!(saved.mirrors[0].name, "Merged");
    assert_eq!(saved.active_translation_provider, TranslationProviderId::Baidu);
    assert_eq!(harness.store.value(&CredentialKey::Provider(TranslationProviderId::Baidu)).as_deref(), Some("shared-lock-secret"));
    assert_eq!(harness.runtime_snapshot().await, routing_snapshot(&saved));
}

#[tokio::test]
async fn get_settings_waits_for_paused_credential_mutation_and_returns_committed_view() {
    let harness = Harness::new().await;
    harness
        .save_translation(ai_translation_request(PROFILE_ONE_ID, HEADER_ONE_ID))
        .await
        .unwrap();
    let (mutation_paused, resume_mutation) = harness.store.pause_on_operation(2);
    let save = {
        let harness = harness.clone();
        tokio::spawn(async move {
            harness
                .save_translation(ai_translation_request(PROFILE_TWO_ID, HEADER_TWO_ID))
                .await
        })
    };
    mutation_paused.await.unwrap();
    let mut read = {
        let harness = harness.clone();
        tokio::spawn(async move { harness.get_settings().await })
    };

    assert!(
        tokio::time::timeout(Duration::from_millis(50), &mut read)
            .await
            .is_err(),
        "the reader must wait while credential changes are uncommitted"
    );
    resume_mutation.send(()).unwrap();

    let committed = save.await.unwrap().unwrap();
    let observed = read.await.unwrap().unwrap();
    assert_eq!(observed, committed);
    assert_eq!(observed.active_ai_profile_id.as_deref(), Some(PROFILE_TWO_ID));
    assert_eq!(observed.ai_profiles[0].api_key_status, CredentialStatus::Configured);
    assert_eq!(observed.ai_profiles[0].headers[0].value_status, CredentialStatus::Configured);
}

#[tokio::test]
async fn get_settings_waits_for_failed_save_rollback_and_returns_old_view() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("octopus.sqlite");
    let repo = Repository::new_file(&path).await.unwrap();
    let harness = Harness {
        runtime: runtime(&repo).await,
        repo,
        store: Arc::new(MemoryCredentialStore::default()),
        save_lock: Arc::new(AsyncMutex::new(())),
    };
    let old_view = harness
        .save_translation(ai_translation_request(PROFILE_ONE_ID, HEADER_ONE_ID))
        .await
        .unwrap();
    let mut connection = SqliteConnection::connect(&format!("sqlite:{}", path.display()))
        .await
        .unwrap();
    sqlx::query(
        "CREATE TRIGGER fail_concurrent_settings_save BEFORE UPDATE ON app_settings BEGIN SELECT RAISE(FAIL, 'injected concurrent settings save failure'); END",
    )
    .execute(&mut connection)
    .await
    .unwrap();
    let (mutation_paused, resume_mutation) = harness.store.pause_on_operation(2);
    let save = {
        let harness = harness.clone();
        tokio::spawn(async move {
            harness
                .save_translation(ai_translation_request(PROFILE_TWO_ID, HEADER_TWO_ID))
                .await
        })
    };
    mutation_paused.await.unwrap();
    let mut read = {
        let harness = harness.clone();
        tokio::spawn(async move { harness.get_settings().await })
    };

    assert!(
        tokio::time::timeout(Duration::from_millis(50), &mut read)
            .await
            .is_err(),
        "the reader must wait until failed-save compensation finishes"
    );
    resume_mutation.send(()).unwrap();

    let error = save.await.unwrap().expect_err("the database trigger must reject the save");
    assert_eq!(error.code(), "settings_save_failed");
    let observed = read.await.unwrap().unwrap();
    assert_eq!(observed, old_view);
    assert_eq!(observed.active_ai_profile_id.as_deref(), Some(PROFILE_ONE_ID));
    assert_eq!(observed.ai_profiles[0].api_key_status, CredentialStatus::Configured);
    assert_eq!(observed.ai_profiles[0].headers[0].value_status, CredentialStatus::Configured);
}

#[tokio::test]
async fn unavailable_keyring_still_allows_each_noncredential_category_save() {
    let harness = Harness::with_store(MemoryCredentialStore::unavailable()).await;

    harness
        .save_network(SaveNetworkSettingsRequest {
            proxy_url: Some("http://allowed-proxy.example:8080".into()),
        })
        .await
        .unwrap();
    harness
        .save_mirrors(SaveMirrorSettingsRequest {
            mirrors: vec![mirror_input(None, "Allowed", "https://allowed.example/{url}", true)],
        })
        .await
        .unwrap();
    let mut providers = provider_inputs();
    provider_mut(&mut providers, TranslationProviderId::LibreTranslate).endpoint =
        Some("https://libre.internal".into());
    let response = harness
        .save_translation(SaveTranslationSettingsRequest {
            translation_mode: TranslationMode::Provider,
            active_ai_profile_id: None,
            ai_profiles: Vec::new(),
            active_translation_provider: TranslationProviderId::LibreTranslate,
            translation_providers: providers,
        })
        .await
        .unwrap();

    assert_eq!(response.proxy_url.as_deref(), Some("http://allowed-proxy.example:8080"));
    assert_eq!(response.mirrors[0].name, "Allowed");
    assert_eq!(response.active_translation_provider, TranslationProviderId::LibreTranslate);
    assert_eq!(harness.runtime_snapshot().await, routing_snapshot(&harness.repo.get_settings().await.unwrap()));
}

#[tokio::test]
async fn unavailable_keyring_allows_a_brand_new_active_keyless_ai_profile() {
    let server = MockServer::start_async().await;
    let authorized_request = server
        .mock_async(|when, then| {
            when.method(POST)
                .path("/v1/chat/completions")
                .header_exists("authorization");
            then.status(500);
        })
        .await;
    let keyless_request = server
        .mock_async(|when, then| {
            when.method(POST).path("/v1/chat/completions");
            then.status(200).json_body(json!({
                "choices": [{ "message": { "content": "keyless runtime" } }]
            }));
        })
        .await;
    let harness = Harness::with_store(MemoryCredentialStore::unavailable()).await;

    let view = harness
        .save_translation(SaveTranslationSettingsRequest {
            translation_mode: TranslationMode::Ai,
            active_ai_profile_id: Some(PROFILE_ONE_ID.into()),
            ai_profiles: vec![AiProfileInput {
                id: PROFILE_ONE_ID.into(),
                name: "Local Keyless".into(),
                base_url: format!("{}/v1", server.base_url()),
                model: "local-model".into(),
                api_key: None,
                clear_api_key: false,
                headers: Vec::new(),
            }],
            active_translation_provider: TranslationProviderId::LibreTranslate,
            translation_providers: provider_inputs(),
        })
        .await
        .expect("a new keyless AI profile must not require credential access");
    let stored = harness.repo.get_settings().await.unwrap();
    let canonical = harness.get_settings().await.unwrap();

    assert_eq!(stored.translation_mode, TranslationMode::Ai);
    assert_eq!(stored.active_ai_profile_id.as_deref(), Some(PROFILE_ONE_ID));
    assert_eq!(stored.ai_profiles.len(), 1);
    assert_eq!(stored.ai_profiles[0].name, "Local Keyless");
    assert_eq!(stored.ai_profiles[0].model, "local-model");
    assert!(stored.ai_profiles[0].headers.is_empty());
    assert_eq!(view, canonical);
    assert_eq!(view.translation_mode, TranslationMode::Ai);
    assert_eq!(view.active_ai_profile_id.as_deref(), Some(PROFILE_ONE_ID));
    assert_eq!(view.ai_profiles.len(), 1);
    assert_eq!(view.ai_profiles[0].api_key_status, CredentialStatus::Unavailable);
    assert!(view.ai_profiles[0].headers.is_empty());
    assert_eq!(harness.runtime_snapshot().await.2, PROFILE_ONE_ID);

    let provider = { harness.runtime.read().await.translation_registry().active_provider() };
    let result = provider
        .translate(TranslationRequest {
            target_language: "zh-CN",
            title: None,
            body: "release notes",
        })
        .await
        .unwrap();
    assert_eq!(result.translated_body, "keyless runtime");
    authorized_request.assert_hits_async(0).await;
    keyless_request.assert_hits_async(1).await;
}

#[tokio::test]
async fn unavailable_keyring_rejects_rebuilding_an_existing_keyless_ai_profile() {
    let harness = Harness::new().await;
    harness
        .save_translation(SaveTranslationSettingsRequest {
            translation_mode: TranslationMode::Ai,
            active_ai_profile_id: Some(PROFILE_ONE_ID.into()),
            ai_profiles: vec![AiProfileInput {
                id: PROFILE_ONE_ID.into(),
                name: "Existing Keyless".into(),
                base_url: "http://127.0.0.1:11434/v1".into(),
                model: "local-model".into(),
                api_key: None,
                clear_api_key: false,
                headers: Vec::new(),
            }],
            active_translation_provider: TranslationProviderId::LibreTranslate,
            translation_providers: provider_inputs(),
        })
        .await
        .unwrap();
    let before = harness.repo.get_settings().await.unwrap();
    let before_runtime = harness.runtime_snapshot().await;
    harness.store.set_unavailable(true);

    let error = harness
        .save_network(SaveNetworkSettingsRequest {
            proxy_url: Some("http://new-proxy.example:8080".into()),
        })
        .await
        .expect_err("an existing profile may have an unreadable API key");

    assert_eq!(error.code(), "credential_store_unavailable");
    assert_record_matches(&harness.repo.get_settings().await.unwrap(), &before);
    assert_eq!(harness.runtime_snapshot().await, before_runtime);
}

#[tokio::test]
async fn unavailable_keyring_rejects_a_new_ai_credential_value_atomically() {
    let harness = Harness::with_store(MemoryCredentialStore::unavailable()).await;
    let before = harness.repo.get_settings().await.unwrap();
    let before_runtime = harness.runtime_snapshot().await;

    let error = harness
        .save_translation(SaveTranslationSettingsRequest {
            translation_mode: TranslationMode::Ai,
            active_ai_profile_id: Some(PROFILE_ONE_ID.into()),
            ai_profiles: vec![AiProfileInput {
                id: PROFILE_ONE_ID.into(),
                name: "New Credential".into(),
                base_url: "http://127.0.0.1:11434/v1".into(),
                model: "local-model".into(),
                api_key: Some("new-secret".into()),
                clear_api_key: false,
                headers: Vec::new(),
            }],
            active_translation_provider: TranslationProviderId::LibreTranslate,
            translation_providers: provider_inputs(),
        })
        .await
        .expect_err("a new credential must not be accepted when it cannot be stored");

    assert_eq!(error.code(), "credential_store_unavailable");
    assert_record_matches(&harness.repo.get_settings().await.unwrap(), &before);
    assert_eq!(harness.runtime_snapshot().await, before_runtime);
}

#[tokio::test]
async fn new_ai_header_metadata_without_a_secret_is_rejected_before_persistence() {
    let harness = Harness::with_store(MemoryCredentialStore::unavailable()).await;
    let before = harness.repo.get_settings().await.unwrap();
    let before_runtime = harness.runtime_snapshot().await;

    let error = harness
        .save_translation(SaveTranslationSettingsRequest {
            translation_mode: TranslationMode::Ai,
            active_ai_profile_id: Some(PROFILE_ONE_ID.into()),
            ai_profiles: vec![AiProfileInput {
                id: PROFILE_ONE_ID.into(),
                name: "Missing Header Secret".into(),
                base_url: "http://127.0.0.1:11434/v1".into(),
                model: "local-model".into(),
                api_key: None,
                clear_api_key: false,
                headers: vec![AiHeaderInput {
                    id: HEADER_ONE_ID.into(),
                    name: "X-Workspace".into(),
                    value: None,
                    clear_value: false,
                }],
            }],
            active_translation_provider: TranslationProviderId::LibreTranslate,
            translation_providers: provider_inputs(),
        })
        .await
        .expect_err("persisted header metadata must retain a readable secret");

    assert_eq!(error.code(), "invalid_settings");
    assert_record_matches(&harness.repo.get_settings().await.unwrap(), &before);
    assert_eq!(harness.runtime_snapshot().await, before_runtime);
}

#[tokio::test]
async fn unavailable_keyring_rejects_translation_credential_changes_and_activation_atomically() {
    enum Attempt {
        Set,
        Delete,
        Activate(TranslationProviderId),
    }
    let attempts = [
        ("set", Attempt::Set),
        ("delete", Attempt::Delete),
        ("activate baidu", Attempt::Activate(TranslationProviderId::Baidu)),
        ("activate google", Attempt::Activate(TranslationProviderId::Google)),
        ("activate microsoft", Attempt::Activate(TranslationProviderId::Microsoft)),
    ];

    for (case, attempt) in attempts {
        let harness = Harness::with_store(MemoryCredentialStore::unavailable()).await;
        let before = harness.repo.get_settings().await.unwrap();
        let before_runtime = harness.runtime_snapshot().await;
        let mut providers = provider_inputs();
        let mut active = TranslationProviderId::LibreTranslate;
        match attempt {
            Attempt::Set => {
                provider_mut(&mut providers, TranslationProviderId::Baidu).credential =
                    Some("new-secret".into());
            }
            Attempt::Delete => {
                provider_mut(&mut providers, TranslationProviderId::Baidu).clear_credential = true;
            }
            Attempt::Activate(provider) => active = provider,
        }

        let error = harness
            .save_translation(SaveTranslationSettingsRequest {
                translation_mode: TranslationMode::Provider,
                active_ai_profile_id: None,
                ai_profiles: Vec::new(),
                active_translation_provider: active,
                translation_providers: providers,
            })
            .await
            .expect_err(case);

        assert!(error.to_string().to_lowercase().contains("credential"), "{case}: {error}");
        assert_record_matches(&harness.repo.get_settings().await.unwrap(), &before);
        assert_eq!(harness.runtime_snapshot().await, before_runtime, "{case}");
    }
}

#[tokio::test]
async fn unavailable_active_ai_credentials_reject_runtime_rebuild_and_preserve_live_headers() {
    let server = MockServer::start_async().await;
    let credentialed_request = server
        .mock_async(|when, then| {
            when.method("POST")
                .path("/v1/chat/completions")
                .header("authorization", "Bearer ai-secret")
                .header("x-workspace", "header-secret");
            then.status(200).json_body(serde_json::json!({
                "choices": [{ "message": { "content": "old runtime" } }]
            }));
        })
        .await;
    let harness = Harness::new().await;
    let mut initial_request = ai_translation_request(PROFILE_ONE_ID, HEADER_ONE_ID);
    initial_request.ai_profiles[0].base_url = format!("{}/v1", server.base_url());
    harness.save_translation(initial_request).await.unwrap();
    let before = harness.repo.get_settings().await.unwrap();
    harness.store.set_unavailable(true);

    let error = harness
        .save_network(SaveNetworkSettingsRequest {
            proxy_url: Some("http://new-proxy.example:8080".into()),
        })
        .await
        .expect_err("an incomplete active AI credential snapshot must reject a runtime rebuild");

    assert_eq!(error.code(), "credential_store_unavailable");
    assert_record_matches(&harness.repo.get_settings().await.unwrap(), &before);
    let provider = { harness.runtime.read().await.translation_registry().active_provider() };
    let result = provider
        .translate(TranslationRequest {
            target_language: "zh-CN",
            title: None,
            body: "release notes",
        })
        .await
        .unwrap();
    assert_eq!(result.translated_body, "old runtime");
    credentialed_request.assert_async().await;
}

#[tokio::test]
async fn test_ai_translation_uses_unsaved_values_without_persisting() {
    let server = MockServer::start_async().await;
    let response = server
        .mock_async(|when, then| {
            when.method(POST)
                .path("/v1/chat/completions")
                .header("authorization", "Bearer draft-secret")
                .header("x-draft", "yes")
                .json_body(json!({
                    "model": "gpt-4.1-mini",
                    "stream": false,
                    "messages": [
                        { "role": "system", "content": octopus_lib::translation::provider::OPENAI_TRANSLATION_SYSTEM_PROMPT },
                        { "role": "user", "content": "Hello" }
                    ]
                }));
            then.status(200).json_body(json!({
                "choices": [{ "message": { "content": "你好" } }]
            }));
        })
        .await;
    let harness = Harness::new().await;
    let before = harness.repo.get_settings().await.unwrap();
    let before_runtime = harness.runtime_snapshot().await;
    let before_credentials = harness.store.snapshot();

    let result = test_ai_translation(
        &harness.repo,
        &harness.runtime,
        &harness.store,
        &harness.save_lock,
        TestAiTranslationRequest {
            profile: ai_profile_input(&format!("{}/v1", server.base_url())),
        },
    )
    .await
    .unwrap();

    assert!(result.latency_ms < 30_000);
    assert_eq!(result.sample, "你好");
    assert_eq!(harness.repo.get_settings().await.unwrap(), before);
    assert_eq!(harness.runtime_snapshot().await, before_runtime);
    assert_eq!(harness.store.snapshot(), before_credentials);
    assert_eq!(harness.store.operation_count(), 0);
    response.assert_hits_async(1).await;
}

#[tokio::test]
async fn test_ai_translation_reuses_saved_secrets_for_unchanged_draft_fields() {
    let server = MockServer::start_async().await;
    let response = server
        .mock_async(|when, then| {
            when.method(POST)
                .path("/v1/chat/completions")
                .header("authorization", "Bearer saved-secret")
                .header("x-saved", "saved-header");
            then.status(200).json_body(json!({
                "choices": [{ "message": { "content": "你好" } }]
            }));
        })
        .await;
    let harness = Harness::new().await;
    let mut saved = ai_translation_request(PROFILE_ONE_ID, HEADER_ONE_ID);
    saved.ai_profiles[0].base_url = format!("{}/v1", server.base_url());
    saved.ai_profiles[0].api_key = Some("saved-secret".into());
    saved.ai_profiles[0].headers[0].name = "X-Saved".into();
    saved.ai_profiles[0].headers[0].value = Some("saved-header".into());
    harness.save_translation(saved).await.unwrap();
    harness.store.reset_operation_count();
    let before = harness.repo.get_settings().await.unwrap();
    let before_runtime = harness.runtime_snapshot().await;
    let before_credentials = harness.store.snapshot();
    let mut profile = ai_profile_input(&format!("{}/v1", server.base_url()));
    profile.api_key = None;
    profile.headers[0].name = "X-Saved".into();
    profile.headers[0].value = None;

    test_ai_translation(
        &harness.repo,
        &harness.runtime,
        &harness.store,
        &harness.save_lock,
        TestAiTranslationRequest { profile },
    )
    .await
    .unwrap();

    assert_eq!(harness.repo.get_settings().await.unwrap(), before);
    assert_eq!(harness.runtime_snapshot().await, before_runtime);
    assert_eq!(harness.store.snapshot(), before_credentials);
    assert_eq!(harness.store.operation_count(), 0);
    response.assert_hits_async(1).await;
}

#[tokio::test]
async fn saved_credentials_cannot_be_rebound_by_draft_or_save() {
    let server = MockServer::start_async().await;
    let unexpected = server.mock_async(|_, then| { then.status(500); }).await;
    let harness = Harness::new().await;
    let mut saved = ai_translation_request(PROFILE_ONE_ID, HEADER_ONE_ID);
    saved.ai_profiles[0].base_url = format!("{}/v1", server.base_url());
    let view = harness.save_translation(saved).await.unwrap();
    for case in ["key", "header", "rename"] {
        let mut request = translation_request_from_view(&view);
        let draft = &mut request.ai_profiles[0];
        if case == "rename" {
            draft.headers[0].name = "X-Other".into();
        } else {
            draft.base_url = format!("{}/different", server.base_url());
            if case == "key" {
                draft.headers.clear();
            } else {
                draft.api_key = Some("different-key".into());
            }
        }
        let preview = TestAiTranslationRequest { profile: draft.clone() };
        assert_eq!(harness.test_ai_translation(preview.clone()).await.unwrap_err(), AiTranslationTestError::InvalidRequest);
        let error = octopus_lib::settings::list_ai_models(
            &harness.repo, &harness.runtime, &harness.store, &harness.save_lock, preview,
        ).await.unwrap_err();
        assert_eq!(error, AiTranslationTestError::InvalidRequest);
        assert_eq!(harness.save_translation(request).await.unwrap_err().code(), "invalid_settings");
        assert_eq!(harness.get_settings().await.unwrap(), view);
    }
    unexpected.assert_hits_async(0).await;
}

#[tokio::test]
async fn model_discovery_combines_draft_and_saved_values_without_requiring_a_model_or_persisting() {
    let server = MockServer::start_async().await;
    let models = server.mock_async(|when, then| {
        when.method("GET").path("/v1/models")
            .header("authorization", "Bearer ai-secret")
            .header("x-workspace", "draft-workspace");
        then.status(200).json_body(json!({"data": [
            {"id": " beta "}, {"id": "alpha"}, {"id": "beta"}, {"id": ""},
            {"id": "ai-secret"}, {"id": "draft-workspace"}
        ]}));
    }).await;
    let harness = Harness::new().await;
    let mut saved = ai_translation_request(PROFILE_ONE_ID, HEADER_ONE_ID);
    saved.ai_profiles[0].base_url = format!("{}/v1", server.base_url());
    let view = harness.save_translation(saved).await.unwrap();
    let before = harness.store.snapshot();
    let mut profile = translation_request_from_view(&view).ai_profiles.remove(0);
    profile.model.clear();
    profile.name.clear();
    profile.base_url.push('/');
    profile.headers[0].value = Some("draft-workspace".into());
    let ids = octopus_lib::settings::list_ai_models(
        &harness.repo, &harness.runtime, &harness.store, &harness.save_lock,
        TestAiTranslationRequest { profile },
    ).await.unwrap();
    assert_eq!(ids, ["alpha", "beta"]);
    assert_eq!(harness.store.snapshot(), before);
    assert_eq!(harness.get_settings().await.unwrap(), view);
    models.assert_hits_async(1).await;
}

#[tokio::test]
async fn test_ai_translation_waits_for_paused_credential_commit_and_uses_committed_secrets() {
    let server = MockServer::start_async().await;
    let committed = server
        .mock_async(|when, then| {
            when.method(POST)
                .path("/v1/chat/completions")
                .header("authorization", "Bearer committed-api-key")
                .header("x-workspace", "committed-header");
            then.status(200).json_body(json!({
                "choices": [{ "message": { "content": "你好" } }]
            }));
        })
        .await;
    let stale = server
        .mock_async(|when, then| {
            when.method(POST)
                .path("/v1/chat/completions")
                .header("authorization", "Bearer ai-secret")
                .header("x-workspace", "header-secret");
            then.status(500);
        })
        .await;
    let mixed_api_key = server
        .mock_async(|when, then| {
            when.method(POST)
                .path("/v1/chat/completions")
                .header("authorization", "Bearer committed-api-key")
                .header("x-workspace", "header-secret");
            then.status(500);
        })
        .await;
    let mixed_header = server
        .mock_async(|when, then| {
            when.method(POST)
                .path("/v1/chat/completions")
                .header("authorization", "Bearer ai-secret")
                .header("x-workspace", "committed-header");
            then.status(500);
        })
        .await;
    let harness = Harness::new().await;
    let mut initial = ai_translation_request(PROFILE_ONE_ID, HEADER_ONE_ID);
    initial.ai_profiles[0].base_url = format!("{}/v1", server.base_url());
    harness.save_translation(initial.clone()).await.unwrap();
    let mut replacement = initial;
    replacement.ai_profiles[0].api_key = Some("committed-api-key".into());
    replacement.ai_profiles[0].headers[0].value = Some("committed-header".into());
    let (mutation_paused, resume_mutation) = harness.store.pause_on_operation(2);
    let save = {
        let harness = harness.clone();
        tokio::spawn(async move { harness.save_translation(replacement).await })
    };
    mutation_paused.await.unwrap();
    let mut profile = ai_profile_input(&format!("{}/v1", server.base_url()));
    profile.api_key = None;
    profile.headers[0].name = "X-Workspace".into();
    profile.headers[0].value = None;
    let mut connection_test = {
        let harness = harness.clone();
        tokio::spawn(async move {
            harness
                .test_ai_translation(TestAiTranslationRequest { profile })
                .await
        })
    };

    assert!(
        tokio::time::timeout(Duration::from_millis(50), &mut connection_test)
            .await
            .is_err(),
        "the connection test must wait while credential changes are uncommitted"
    );
    resume_mutation.send(()).unwrap();

    save.await.unwrap().unwrap();
    connection_test.await.unwrap().unwrap();
    committed.assert_hits_async(1).await;
    stale.assert_hits_async(0).await;
    mixed_api_key.assert_hits_async(0).await;
    mixed_header.assert_hits_async(0).await;
}

#[tokio::test]
async fn test_ai_translation_waits_for_paused_credential_rollback_and_uses_restored_secrets() {
    let server = MockServer::start_async().await;
    let restored = server
        .mock_async(|when, then| {
            when.method(POST)
                .path("/v1/chat/completions")
                .header("authorization", "Bearer ai-secret")
                .header("x-workspace", "header-secret");
            then.status(200).json_body(json!({
                "choices": [{ "message": { "content": "你好" } }]
            }));
        })
        .await;
    let transient = server
        .mock_async(|when, then| {
            when.method(POST)
                .path("/v1/chat/completions")
                .header("authorization", "Bearer transient-api-key")
                .header("x-workspace", "transient-header");
            then.status(500);
        })
        .await;
    let mixed_api_key = server
        .mock_async(|when, then| {
            when.method(POST)
                .path("/v1/chat/completions")
                .header("authorization", "Bearer transient-api-key")
                .header("x-workspace", "header-secret");
            then.status(500);
        })
        .await;
    let mixed_header = server
        .mock_async(|when, then| {
            when.method(POST)
                .path("/v1/chat/completions")
                .header("authorization", "Bearer ai-secret")
                .header("x-workspace", "transient-header");
            then.status(500);
        })
        .await;
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("octopus.sqlite");
    let repo = Repository::new_file(&path).await.unwrap();
    let harness = Harness {
        runtime: runtime(&repo).await,
        repo,
        store: Arc::new(MemoryCredentialStore::default()),
        save_lock: Arc::new(AsyncMutex::new(())),
    };
    let mut initial = ai_translation_request(PROFILE_ONE_ID, HEADER_ONE_ID);
    initial.ai_profiles[0].base_url = format!("{}/v1", server.base_url());
    harness.save_translation(initial.clone()).await.unwrap();
    let mut connection = SqliteConnection::connect(&format!("sqlite:{}", path.display()))
        .await
        .unwrap();
    sqlx::query(
        "CREATE TRIGGER fail_connection_test_snapshot_save BEFORE UPDATE ON app_settings BEGIN SELECT RAISE(FAIL, 'injected connection test snapshot failure'); END",
    )
    .execute(&mut connection)
    .await
    .unwrap();
    let mut replacement = initial;
    replacement.ai_profiles[0].api_key = Some("transient-api-key".into());
    replacement.ai_profiles[0].headers[0].value = Some("transient-header".into());
    let (mutation_paused, resume_mutation) = harness.store.pause_on_operation(2);
    let save = {
        let harness = harness.clone();
        tokio::spawn(async move { harness.save_translation(replacement).await })
    };
    mutation_paused.await.unwrap();
    let mut profile = ai_profile_input(&format!("{}/v1", server.base_url()));
    profile.api_key = None;
    profile.headers[0].name = "X-Workspace".into();
    profile.headers[0].value = None;
    let mut connection_test = {
        let harness = harness.clone();
        tokio::spawn(async move {
            harness
                .test_ai_translation(TestAiTranslationRequest { profile })
                .await
        })
    };

    assert!(
        tokio::time::timeout(Duration::from_millis(50), &mut connection_test)
            .await
            .is_err(),
        "the connection test must wait until failed-save compensation finishes"
    );
    resume_mutation.send(()).unwrap();

    let error = save
        .await
        .unwrap()
        .expect_err("the database trigger must reject the save");
    assert_eq!(error.code(), "settings_save_failed");
    connection_test.await.unwrap().unwrap();
    restored.assert_hits_async(1).await;
    transient.assert_hits_async(0).await;
    mixed_api_key.assert_hits_async(0).await;
    mixed_header.assert_hits_async(0).await;
}

#[tokio::test]
async fn test_ai_translation_releases_settings_lock_before_slow_http_io() {
    let server = MockServer::start_async().await;
    let slow_response = server
        .mock_async(|when, then| {
            when.method(POST).path("/v1/chat/completions");
            then.status(200)
                .delay(Duration::from_secs(1))
                .json_body(json!({
                    "choices": [{ "message": { "content": "你好" } }]
                }));
        })
        .await;
    let harness = Harness::new().await;
    let connection_test = {
        let harness = harness.clone();
        let request = TestAiTranslationRequest {
            profile: ai_profile_input(&format!("{}/v1", server.base_url())),
        };
        tokio::spawn(async move { harness.test_ai_translation(request).await })
    };
    tokio::time::timeout(Duration::from_secs(1), async {
        loop {
            if slow_response.hits_async().await == 1 {
                break;
            }
            tokio::task::yield_now().await;
        }
    })
    .await
    .expect("the connection test must reach the slow HTTP response");

    let saved = tokio::time::timeout(
        Duration::from_millis(250),
        harness.save_network(SaveNetworkSettingsRequest {
            proxy_url: Some("http://lock-released.example:8080".into()),
        }),
    )
    .await
    .expect("a slow connection test must not retain the settings lock")
    .unwrap();

    assert_eq!(saved.proxy_url.as_deref(), Some("http://lock-released.example:8080"));
    connection_test.await.unwrap().unwrap();
    slow_response.assert_hits_async(1).await;
}

#[tokio::test]
async fn test_ai_translation_reports_request_latency() {
    let server = MockServer::start_async().await;
    server
        .mock_async(|when, then| {
            when.method(POST).path("/chat/completions");
            then.status(200)
                .delay(Duration::from_millis(50))
                .json_body(json!({
                    "choices": [{ "message": { "content": "你好" } }]
                }));
        })
        .await;
    let harness = Harness::new().await;

    let result = test_ai_translation(
        &harness.repo,
        &harness.runtime,
        &harness.store,
        &harness.save_lock,
        TestAiTranslationRequest {
            profile: ai_profile_input(&server.base_url()),
        },
    )
    .await
    .unwrap();

    assert!(result.latency_ms >= 40, "reported {} ms", result.latency_ms);
    assert!(result.latency_ms < 30_000);
}

#[tokio::test]
async fn test_ai_translation_rejects_query_and_fragment_before_credentials_or_http() {
    for (case, suffix) in [
        ("URL query", "?tenant=x"),
        ("URL fragment", "#fragment"),
    ] {
        let server = MockServer::start_async().await;
        let response = server
            .mock_async(|when, then| {
                when.method(POST).path("/v1/chat/completions");
                then.status(200).json_body(json!({
                    "choices": [{ "message": { "content": "unexpected" } }]
                }));
            })
            .await;
        let harness = Harness::new().await;
        let mut saved = ai_translation_request(PROFILE_ONE_ID, HEADER_ONE_ID);
        saved.ai_profiles[0].base_url = format!("{}/v1", server.base_url());
        harness.save_translation(saved).await.unwrap();
        harness.store.reset_operation_count();
        let before = harness.repo.get_settings().await.unwrap();
        let before_runtime = harness.runtime_snapshot().await;
        let before_credentials = harness.store.snapshot();
        let mut profile = ai_profile_input(&format!("{}/v1{suffix}", server.base_url()));
        profile.api_key = None;
        profile.headers[0].name = "X-Workspace".into();
        profile.headers[0].value = None;

        let error = test_ai_translation(
            &harness.repo,
            &harness.runtime,
            &harness.store,
            &harness.save_lock,
            TestAiTranslationRequest { profile },
        )
        .await
        .expect_err(case);

        assert_eq!(error, AiTranslationTestError::InvalidRequest, "{case}");
        assert_eq!(harness.repo.get_settings().await.unwrap(), before, "{case}");
        assert_eq!(harness.runtime_snapshot().await, before_runtime, "{case}");
        assert_eq!(harness.store.snapshot(), before_credentials, "{case}");
        assert_eq!(harness.store.operation_count(), 0, "{case}");
        response.assert_hits_async(0).await;
    }
}

#[tokio::test]
async fn test_ai_translation_maps_provider_outcomes_to_stable_codes() {
    for (status, expected, code) in [
        (401, AiTranslationTestError::Authentication, "authentication"),
        (403, AiTranslationTestError::Authentication, "authentication"),
        (404, AiTranslationTestError::NotFound, "not_found"),
        (429, AiTranslationTestError::RateLimited, "rate_limited"),
        (400, AiTranslationTestError::Http, "http"),
        (418, AiTranslationTestError::Http, "http"),
        (500, AiTranslationTestError::Http, "http"),
    ] {

        let server = MockServer::start_async().await;
        let response = server
            .mock_async(|when, then| {
                when.method(POST).path("/chat/completions");
                then.status(status);
            })
            .await;
        let harness = Harness::new().await;
        let before = harness.repo.get_settings().await.unwrap();
        let before_runtime = harness.runtime_snapshot().await;

        let error = test_ai_translation(
            &harness.repo,
            &harness.runtime,
            &harness.store,
            &harness.save_lock,
            TestAiTranslationRequest {
                profile: ai_profile_input(&server.base_url()),
            },
        )
        .await
        .unwrap_err();

        assert_eq!(error, expected);
        assert_eq!(error.code(), code);
        assert_eq!(harness.repo.get_settings().await.unwrap(), before);
        assert_eq!(harness.runtime_snapshot().await, before_runtime);
        response.assert_hits_async(1).await;
    }

    let server = MockServer::start_async().await;
    server
        .mock_async(|when, then| {
            when.method(POST).path("/chat/completions");
            then.status(200).json_body(json!({ "choices": [] }));
        })
        .await;
    let harness = Harness::new().await;
    let provider_error = test_ai_translation(
        &harness.repo,
        &harness.runtime,
        &harness.store,
        &harness.save_lock,
        TestAiTranslationRequest {
            profile: ai_profile_input(&server.base_url()),
        },
    )
    .await
    .unwrap_err();
    assert_eq!(provider_error, AiTranslationTestError::Provider);
    assert_eq!(provider_error.code(), "provider");

    let invalid_json_server = MockServer::start_async().await;
    invalid_json_server
        .mock_async(|when, then| {
            when.method(POST).path("/chat/completions");
            then.status(200)
                .header("content-type", "application/json")
                .body("not valid JSON");
        })
        .await;
    let invalid_json = test_ai_translation(
        &harness.repo,
        &harness.runtime,
        &harness.store,
        &harness.save_lock,
        TestAiTranslationRequest {
            profile: ai_profile_input(&invalid_json_server.base_url()),
        },
    )
    .await
    .unwrap_err();
    assert_eq!(invalid_json, AiTranslationTestError::Provider);
    assert_eq!(invalid_json.code(), "provider");

    let mut invalid_profile = ai_profile_input("not a URL");
    invalid_profile.api_key = None;
    let invalid_request = test_ai_translation(
        &harness.repo,
        &harness.runtime,
        &harness.store,
        &harness.save_lock,
        TestAiTranslationRequest {
            profile: invalid_profile,
        },
    )
    .await
    .unwrap_err();
    assert_eq!(invalid_request, AiTranslationTestError::InvalidRequest);
    assert_eq!(invalid_request.code(), "invalid_request");

    let mut missing_model = ai_profile_input("https://ai.example.test/v1");
    missing_model.model = " ".into();
    let invalid_field = test_ai_translation(
        &harness.repo,
        &harness.runtime,
        &harness.store,
        &harness.save_lock,
        TestAiTranslationRequest {
            profile: missing_model,
        },
    )
    .await
    .unwrap_err();
    assert_eq!(invalid_field, AiTranslationTestError::InvalidRequest);
    assert_eq!(invalid_field.code(), "invalid_request");

}

#[tokio::test]
async fn test_ai_translation_maps_non_timeout_transport_failure_to_network_code() {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    let server = std::thread::spawn(move || {
        use std::io::{Read, Write};

        let (mut stream, _) = listener.accept().unwrap();
        let mut client_hello = [0_u8; 1024];
        let _ = stream.read(&mut client_hello);
        let _ = stream.write_all(b"HTTP/1.1 400 Bad Request\r\ncontent-length: 0\r\n\r\n");
    });
    let harness = Harness::new().await;

    let error = harness
        .test_ai_translation(TestAiTranslationRequest {
            profile: ai_profile_input(&format!("https://{address}")),
        })
        .await
        .unwrap_err();
    server.join().unwrap();

    assert_eq!(error, AiTranslationTestError::Network);
    assert_eq!(error.code(), "network");
}

#[test]
fn test_ai_translation_maps_timeout_to_stable_code() {
    let timeout = AiTranslationTestError::from(TranslationError::Timeout);

    assert_eq!(timeout, AiTranslationTestError::Timeout);
    assert_eq!(timeout.code(), "timeout");
}


fn ai_profile_input(base_url: &str) -> AiProfileInput {
    AiProfileInput {
        id: PROFILE_ONE_ID.into(),
        name: "Draft AI".into(),
        base_url: base_url.into(),
        model: "gpt-4.1-mini".into(),
        api_key: Some("draft-secret".into()),
        clear_api_key: false,
        headers: vec![AiHeaderInput {
            id: HEADER_ONE_ID.into(),
            name: "X-Draft".into(),
            value: Some("yes".into()),
            clear_value: false,
        }],
    }
}

#[derive(Clone)]
struct Harness {
    repo: Repository,
    runtime: Arc<RwLock<RuntimeServices>>,
    store: Arc<MemoryCredentialStore>,
    save_lock: Arc<AsyncMutex<()>>,
}

impl Harness {
    async fn new() -> Self {
        Self::with_store(MemoryCredentialStore::default()).await
    }

    async fn with_store(store: MemoryCredentialStore) -> Self {
        let repo = Repository::new_in_memory().await.unwrap();
        let runtime = runtime(&repo).await;
        Self {
            repo,
            runtime,
            store: Arc::new(store),
            save_lock: Arc::new(AsyncMutex::new(())),
        }
    }

    async fn save_network(
        &self,
        request: SaveNetworkSettingsRequest,
    ) -> Result<SettingsView, SettingsError> {
        save_network_settings(&self.repo, &self.runtime, &self.store, &self.save_lock, request).await
    }

    async fn save_mirrors(
        &self,
        request: SaveMirrorSettingsRequest,
    ) -> Result<SettingsView, SettingsError> {
        save_mirror_settings(&self.repo, &self.runtime, &self.store, &self.save_lock, request).await
    }

    async fn save_translation(
        &self,
        request: SaveTranslationSettingsRequest,
    ) -> Result<SettingsView, SettingsError> {
        save_translation_settings(&self.repo, &self.runtime, &self.store, &self.save_lock, request)
            .await
    }

    async fn save_download(
        &self,
        request: SaveDownloadSettingsRequest,
    ) -> Result<SettingsView, SettingsError> {
        save_download_settings(&self.repo, &self.runtime, &self.store, &self.save_lock, request)
            .await
    }

    async fn get_settings(&self) -> Result<SettingsView, SettingsError> {
        get_settings(&self.repo, &self.store, &self.save_lock).await
    }

    async fn test_ai_translation(
        &self,
        request: TestAiTranslationRequest,
    ) -> Result<AiTranslationTestResult, AiTranslationTestError> {
        test_ai_translation(
            &self.repo,
            &self.runtime,
            &self.store,
            &self.save_lock,
            request,
        )
        .await
    }

    async fn runtime_snapshot(&self) -> RuntimeRouting {
        let (proxy_url, mirrors, active_provider) = self.runtime.read().await.routing_snapshot();
        (
            proxy_url,
            mirrors
                .into_iter()
                .map(|mirror| (mirror.name, mirror.url_template, mirror.enabled))
                .collect(),
            active_provider,
        )
    }
}

async fn runtime(repo: &Repository) -> Arc<RwLock<RuntimeServices>> {
    let settings = repo.get_settings().await.unwrap();
    Arc::new(RwLock::new(RuntimeServices::for_tests(&settings).unwrap()))
}

async fn install_record(harness: &Harness, settings: &SettingsRecord) {
    harness.repo.persist_settings(settings).await.unwrap();
    *harness.runtime.write().await = RuntimeServices::for_tests(settings).unwrap();
}

type RuntimeRouting = (
    Option<String>,
    Vec<(String, String, bool)>,
    String,
);

fn routing_snapshot(record: &SettingsRecord) -> RuntimeRouting {
    (
        record.proxy_url.clone(),
        record
            .mirrors
            .iter()
            .map(|mirror| (mirror.name.clone(), mirror.url_template.clone(), mirror.enabled))
            .collect(),
        record.active_translation_provider.as_str().to_owned(),
    )
}

#[derive(Default)]
struct MemoryCredentialStore {
    values: Mutex<HashMap<CredentialKey, String>>,
    unavailable: AtomicBool,
    operation: AtomicUsize,
    fail_on: AtomicUsize,
    second_fail_on: AtomicUsize,
    fail_after_change_on: AtomicUsize,
    pause_on: AtomicUsize,
    pause: Mutex<Option<(oneshot::Sender<()>, oneshot::Receiver<()>)>>,
}

impl MemoryCredentialStore {
    fn unavailable() -> Self {
        Self {
            unavailable: AtomicBool::new(true),
            ..Self::default()
        }
    }

    fn set_unavailable(&self, unavailable: bool) {
        self.unavailable.store(unavailable, Ordering::SeqCst);
    }

    fn seed(&self, provider: TranslationProviderId, value: &str) {
        lock_unpoisoned(&self.values).insert(CredentialKey::Provider(provider), value.into());
    }

    fn value(&self, key: &CredentialKey) -> Option<String> {
        lock_unpoisoned(&self.values).get(key).cloned()
    }

    fn snapshot(&self) -> HashMap<CredentialKey, String> {
        lock_unpoisoned(&self.values).clone()
    }

    fn fail_on_operation(&self, operation: usize) {
        self.operation.store(0, Ordering::SeqCst);
        self.fail_on.store(operation, Ordering::SeqCst);
    }

    fn fail_on_operations(&self, first: usize, second: usize) {
        self.operation.store(0, Ordering::SeqCst);
        self.fail_on.store(first, Ordering::SeqCst);
        self.second_fail_on.store(second, Ordering::SeqCst);
    }

    fn fail_after_change_on_operation(&self, operation: usize) {
        self.operation.store(0, Ordering::SeqCst);
        self.fail_on.store(0, Ordering::SeqCst);
        self.second_fail_on.store(0, Ordering::SeqCst);
        self.fail_after_change_on.store(operation, Ordering::SeqCst);
    }

    fn fail_after_change_and_restoration_on_operations(
        &self,
        change_operation: usize,
        restoration_operation: usize,
    ) {
        self.operation.store(0, Ordering::SeqCst);
        self.fail_on.store(restoration_operation, Ordering::SeqCst);
        self.second_fail_on.store(0, Ordering::SeqCst);
        self.fail_after_change_on
            .store(change_operation, Ordering::SeqCst);
    }

    fn operation_count(&self) -> usize {
        self.operation.load(Ordering::SeqCst)
    }

    fn reset_operation_count(&self) {
        self.operation.store(0, Ordering::SeqCst);
    }

    fn pause_next_change(&self) -> (oneshot::Receiver<()>, oneshot::Sender<()>) {
        let operation = self.operation.load(Ordering::SeqCst) + 1;
        self.install_pause(operation)
    }

    fn pause_on_operation(&self, operation: usize) -> (oneshot::Receiver<()>, oneshot::Sender<()>) {
        self.operation.store(0, Ordering::SeqCst);
        self.install_pause(operation)
    }

    fn install_pause(&self, operation: usize) -> (oneshot::Receiver<()>, oneshot::Sender<()>) {
        let (entered_sender, entered_receiver) = oneshot::channel();
        let (resume_sender, resume_receiver) = oneshot::channel();
        self.pause_on.store(operation, Ordering::SeqCst);
        *lock_unpoisoned(&self.pause) = Some((entered_sender, resume_receiver));
        (entered_receiver, resume_sender)
    }

    async fn before_change(&self) -> Result<usize, CredentialError> {
        if self.unavailable.load(Ordering::SeqCst) {
            return Err(CredentialError::Unavailable);
        }
        let operation = self.operation.fetch_add(1, Ordering::SeqCst) + 1;
        let fail_on = self.fail_on.load(Ordering::SeqCst);
        let second_fail_on = self.second_fail_on.load(Ordering::SeqCst);
        if operation == fail_on || operation == second_fail_on {
            return Err(CredentialError::Operation(format!(
                "injected failure on operation {operation}"
            )));
        }
        if operation == self.pause_on.load(Ordering::SeqCst) {
            let pause = lock_unpoisoned(&self.pause).take();
            if let Some((entered_sender, resume_receiver)) = pause {
                entered_sender.send(()).unwrap();
                resume_receiver.await.unwrap();
            }
        }
        Ok(operation)
    }

    fn after_change(&self, operation: usize) -> Result<(), CredentialError> {
        if operation == self.fail_after_change_on.load(Ordering::SeqCst) {
            return Err(CredentialError::Operation(format!(
                "injected post-mutation failure on operation {operation}"
            )));
        }
        Ok(())
    }
}

#[async_trait]
impl CredentialStore for MemoryCredentialStore {
    async fn get(&self, key: &CredentialKey) -> Result<Option<String>, CredentialError> {
        if self.unavailable.load(Ordering::SeqCst) {
            return Err(CredentialError::Unavailable);
        }
        Ok(lock_unpoisoned(&self.values).get(key).cloned())
    }

    async fn set(&self, key: &CredentialKey, value: &str) -> Result<(), CredentialError> {
        let operation = self.before_change().await?;
        lock_unpoisoned(&self.values).insert(key.clone(), value.into());
        self.after_change(operation)
    }

    async fn delete(&self, key: &CredentialKey) -> Result<(), CredentialError> {
        let operation = self.before_change().await?;
        lock_unpoisoned(&self.values).remove(key);
        self.after_change(operation)
    }
}

fn lock_unpoisoned<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    match mutex.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    }
}

fn traditional_translation_request(
    active_translation_provider: TranslationProviderId,
    translation_providers: Vec<TranslationProviderInput>,
) -> SaveTranslationSettingsRequest {
    SaveTranslationSettingsRequest {
        translation_mode: TranslationMode::Provider,
        active_ai_profile_id: None,
        ai_profiles: Vec::new(),
        active_translation_provider,
        translation_providers,
    }
}

fn ai_translation_request(profile_id: &str, header_id: &str) -> SaveTranslationSettingsRequest {
    SaveTranslationSettingsRequest {
        translation_mode: TranslationMode::Ai,
        active_ai_profile_id: Some(profile_id.into()),
        ai_profiles: vec![AiProfileInput {
            id: profile_id.into(),
            name: " Primary AI ".into(),
            base_url: " https://api.example.com/v1/ ".into(),
            model: " gpt-4.1-mini ".into(),
            api_key: Some("ai-secret".into()),
            clear_api_key: false,
            headers: vec![AiHeaderInput {
                id: header_id.into(),
                name: " X-Workspace ".into(),
                value: Some("header-secret".into()),
                clear_value: false,
            }],
        }],
        active_translation_provider: TranslationProviderId::LibreTranslate,
        translation_providers: provider_inputs(),
    }
}

fn clear_header_request(base_url: &str) -> SaveTranslationSettingsRequest {
    let mut request = ai_translation_request(PROFILE_ONE_ID, HEADER_ONE_ID);
    request.ai_profiles[0].base_url = base_url.into();
    request.ai_profiles[0].api_key = None;
    request.ai_profiles[0].headers[0].value = None;
    request.ai_profiles[0].headers[0].clear_value = true;
    request
}

fn translation_request_from_view(view: &SettingsView) -> SaveTranslationSettingsRequest {
    SaveTranslationSettingsRequest {
        translation_mode: view.translation_mode,
        active_ai_profile_id: view.active_ai_profile_id.clone(),
        ai_profiles: view
            .ai_profiles
            .iter()
            .map(|profile| AiProfileInput {
                id: profile.id.clone(),
                name: profile.name.clone(),
                base_url: profile.base_url.clone(),
                model: profile.model.clone(),
                api_key: None,
                clear_api_key: false,
                headers: profile
                    .headers
                    .iter()
                    .map(|header| AiHeaderInput {
                        id: header.id.clone(),
                        name: header.name.clone(),
                        value: None,
                        clear_value: false,
                    })
                    .collect(),
            })
            .collect(),
        active_translation_provider: view.active_translation_provider,
        translation_providers: view
            .translation_providers
            .iter()
            .map(|provider| TranslationProviderInput {
                provider_id: provider.provider_id,
                endpoint: provider.endpoint.clone(),
                app_id: provider.app_id.clone(),
                project_id: provider.project_id.clone(),
                region: provider.region.clone(),
                credential: None,
                clear_credential: false,
            })
            .collect(),
    }
}

fn assert_ai_secrets_restored_after_failed_replacement(harness: &Harness) {
    assert_eq!(
        harness
            .store
            .value(&CredentialKey::AiApiKey(PROFILE_ONE_ID.into()))
            .as_deref(),
        Some("ai-secret")
    );
    assert_eq!(
        harness
            .store
            .value(&CredentialKey::AiHeaderValue {
                profile_id: PROFILE_ONE_ID.into(),
                header_id: HEADER_ONE_ID.into(),
            })
            .as_deref(),
        Some("header-secret")
    );
    assert_eq!(
        harness.store.value(&CredentialKey::AiApiKey(PROFILE_TWO_ID.into())),
        None
    );
    assert_eq!(
        harness.store.value(&CredentialKey::AiHeaderValue {
            profile_id: PROFILE_TWO_ID.into(),
            header_id: HEADER_TWO_ID.into(),
        }),
        None
    );
}

fn record(
    proxy_url: Option<&str>,
    mirrors: Vec<MirrorSetting>,
    active_translation_provider: TranslationProviderId,
) -> SettingsRecord {
    SettingsRecord {
        proxy_url: proxy_url.map(str::to_owned),
        download_directory: Some("C:/Octopus Downloads".into()),
        mirrors,
        translation_mode: TranslationMode::Provider,
        active_ai_profile_id: None,
        ai_profiles: vec![],
        active_translation_provider,
        translation_providers: provider_records(),
    }
}

fn provider_records() -> Vec<TranslationProviderRecord> {
    vec![
        TranslationProviderRecord {
            provider_id: TranslationProviderId::LibreTranslate,
            endpoint: Some("https://libretranslate.com".into()),
            app_id: None,
            project_id: None,
            region: None,
        },
        TranslationProviderRecord {
            provider_id: TranslationProviderId::Baidu,
            endpoint: None,
            app_id: None,
            project_id: None,
            region: None,
        },
        TranslationProviderRecord {
            provider_id: TranslationProviderId::Google,
            endpoint: None,
            app_id: None,
            project_id: None,
            region: None,
        },
        TranslationProviderRecord {
            provider_id: TranslationProviderId::Microsoft,
            endpoint: None,
            app_id: None,
            project_id: None,
            region: None,
        },
    ]
}


fn provider_inputs() -> Vec<TranslationProviderInput> {
    provider_records()
        .into_iter()
        .map(|provider| TranslationProviderInput {
            provider_id: provider.provider_id,
            endpoint: provider.endpoint,
            app_id: provider.app_id,
            project_id: provider.project_id,
            region: provider.region,
            credential: None,
            clear_credential: false,
        })
        .collect()
}

fn provider_mut(
    providers: &mut [TranslationProviderInput],
    provider_id: TranslationProviderId,
) -> &mut TranslationProviderInput {
    providers
        .iter_mut()
        .find(|provider| provider.provider_id == provider_id)
        .unwrap()
}

fn mirror(
    id: &str,
    name: &str,
    url_template: &str,
    enabled: bool,
    sort_order: i64,
) -> MirrorSetting {
    MirrorSetting {
        id: id.into(),
        name: name.into(),
        url_template: url_template.into(),
        enabled,
        sort_order,
    }
}

fn mirror_input(
    id: Option<&str>,
    name: &str,
    url_template: &str,
    enabled: bool,
) -> MirrorSettingInput {
    MirrorSettingInput {
        id: id.map(str::to_owned),
        name: name.into(),
        url_template: url_template.into(),
        enabled,
    }
}


fn assert_canonical_view(
    actual: &SettingsView,
    expected: &SettingsRecord,
    expected_statuses: [(TranslationProviderId, CredentialStatus); 4],
) {
    assert_eq!(actual.proxy_url, expected.proxy_url);
    assert_eq!(actual.download_directory, expected.download_directory);
    assert_eq!(actual.mirrors, expected.mirrors);
    assert_eq!(actual.active_translation_provider, expected.active_translation_provider);
    assert_eq!(
        actual
            .translation_providers
            .iter()
            .map(|provider| (
                provider.provider_id,
                provider.endpoint.as_deref(),
                provider.app_id.as_deref(),
                provider.project_id.as_deref(),
                provider.region.as_deref(),
                provider.credential_status,
            ))
            .collect::<Vec<_>>(),
        expected
            .translation_providers
            .iter()
            .zip(expected_statuses)
            .map(|(provider, (provider_id, credential_status))| {
                assert_eq!(provider.provider_id, provider_id);
                (
                    provider.provider_id,
                    provider.endpoint.as_deref(),
                    provider.app_id.as_deref(),
                    provider.project_id.as_deref(),
                    provider.region.as_deref(),
                    credential_status,
                )
            })
            .collect::<Vec<_>>()
    );
}

fn assert_record_matches(actual: &SettingsRecord, expected: &SettingsRecord) {
    assert_eq!(actual.proxy_url, expected.proxy_url);
    assert_eq!(actual.download_directory, expected.download_directory);
    assert_eq!(actual.translation_mode, expected.translation_mode);
    assert_eq!(actual.active_ai_profile_id, expected.active_ai_profile_id);
    assert_eq!(actual.ai_profiles, expected.ai_profiles);
    assert_eq!(actual.active_translation_provider, expected.active_translation_provider);
    assert_eq!(actual.mirrors.len(), expected.mirrors.len());
    for (actual, expected) in actual.mirrors.iter().zip(&expected.mirrors) {
        assert_eq!(actual.id, expected.id);
        assert_eq!(actual.name, expected.name);
        assert_eq!(actual.url_template, expected.url_template);
        assert_eq!(actual.enabled, expected.enabled);
        assert_eq!(actual.sort_order, expected.sort_order);
    }
    assert_eq!(
        actual
            .translation_providers
            .iter()
            .map(|provider| (
                provider.provider_id,
                provider.endpoint.as_deref(),
                provider.app_id.as_deref(),
                provider.project_id.as_deref(),
                provider.region.as_deref(),
            ))
            .collect::<Vec<_>>(),
        expected
            .translation_providers
            .iter()
            .map(|provider| (
                provider.provider_id,
                provider.endpoint.as_deref(),
                provider.app_id.as_deref(),
                provider.project_id.as_deref(),
                provider.region.as_deref(),
            ))
            .collect::<Vec<_>>()
    );
}

async fn sqlite_singleton_row_count(path: &std::path::Path) -> i64 {
    let mut connection = SqliteConnection::connect(&format!("sqlite:{}", path.display()))
        .await
        .unwrap();
    sqlx::query("SELECT COUNT(*) AS count FROM app_settings")
        .fetch_one(&mut connection)
        .await
        .unwrap()
        .get("count")
}

async fn sqlite_download_directory(path: &std::path::Path) -> Option<String> {
    let mut connection = SqliteConnection::connect(&format!("sqlite:{}", path.display()))
        .await
        .unwrap();
    sqlx::query("SELECT download_directory FROM app_settings WHERE id=1")
        .fetch_one(&mut connection)
        .await
        .unwrap()
        .get("download_directory")
}
