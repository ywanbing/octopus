use async_trait::async_trait;
use httpmock::MockServer;
use octopus_lib::db::repository::Repository;
use octopus_lib::runtime::RuntimeServices;
use octopus_lib::settings::credentials::{CredentialError, CredentialStore};
use octopus_lib::settings::{
    resolve_download_directory, save_download_settings, save_mirror_settings, save_network_settings,
    save_translation_settings, CredentialStatus, MirrorSetting, MirrorSettingInput,
    SaveDownloadSettingsRequest, SaveMirrorSettingsRequest, SaveNetworkSettingsRequest,
    SaveTranslationSettingsRequest, SettingsError, SettingsRecord, SettingsView,
    TranslationProviderId, TranslationProviderInput, TranslationProviderRecord,
};
use sqlx::{Connection, Row, SqliteConnection};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use tokio::sync::{oneshot, Mutex as AsyncMutex, RwLock};

#[tokio::test]
async fn migration_0002_creates_singleton_defaults_and_four_provider_rows() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("octopus.sqlite");
    let repo = Repository::new_file(&path).await.unwrap();

    let settings = repo.get_settings().await.unwrap();
    assert_eq!(sqlite_singleton_row_count(&path).await, 1);

    assert_eq!(settings.proxy_url, None);
    assert!(settings.mirrors.is_empty());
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
    assert_eq!(harness.store.value(TranslationProviderId::Baidu).as_deref(), Some("secret"));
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
            active_translation_provider: TranslationProviderId::Baidu,
            translation_providers: providers,
        })
        .await
        .unwrap_err();

    assert_eq!(harness.store.value(TranslationProviderId::Baidu).as_deref(), Some("old-baidu"));
    assert_eq!(harness.store.value(TranslationProviderId::Google).as_deref(), Some("old-google"));
    assert_eq!(harness.store.value(TranslationProviderId::Microsoft), None);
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
    assert_eq!(harness.store.value(TranslationProviderId::Baidu).as_deref(), Some("old-baidu"));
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
            active_translation_provider: TranslationProviderId::LibreTranslate,
            translation_providers: providers,
        })
        .await
        .unwrap_err();

    assert_eq!(harness.store.operation_count(), 5, "all compensations must be attempted");
    assert_eq!(
        harness.store.value(TranslationProviderId::Baidu).as_deref(),
        Some("old-baidu"),
        "Baidu compensation runs even after the preceding Google compensation fails"
    );
    assert_eq!(
        harness.store.value(TranslationProviderId::Google),
        None,
        "the injected failure prevents only Google's own compensation"
    );
    assert_eq!(harness.store.value(TranslationProviderId::Microsoft), None);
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
    assert_eq!(harness.store.value(TranslationProviderId::Baidu).as_deref(), Some("shared-lock-secret"));
    assert_eq!(harness.runtime_snapshot().await, routing_snapshot(&saved));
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
    TranslationProviderId,
);

fn routing_snapshot(record: &SettingsRecord) -> RuntimeRouting {
    (
        record.proxy_url.clone(),
        record
            .mirrors
            .iter()
            .map(|mirror| (mirror.name.clone(), mirror.url_template.clone(), mirror.enabled))
            .collect(),
        record.active_translation_provider,
    )
}

#[derive(Default)]
struct MemoryCredentialStore {
    values: Mutex<HashMap<TranslationProviderId, String>>,
    unavailable: AtomicBool,
    operation: AtomicUsize,
    fail_on: AtomicUsize,
    second_fail_on: AtomicUsize,
    pause: Mutex<Option<(oneshot::Sender<()>, oneshot::Receiver<()>)>>,
}

impl MemoryCredentialStore {
    fn unavailable() -> Self {
        Self {
            unavailable: AtomicBool::new(true),
            ..Self::default()
        }
    }

    fn seed(&self, provider: TranslationProviderId, value: &str) {
        lock_unpoisoned(&self.values).insert(provider, value.into());
    }

    fn value(&self, provider: TranslationProviderId) -> Option<String> {
        lock_unpoisoned(&self.values).get(&provider).cloned()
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

    fn operation_count(&self) -> usize {
        self.operation.load(Ordering::SeqCst)
    }

    fn pause_next_change(&self) -> (oneshot::Receiver<()>, oneshot::Sender<()>) {
        let (entered_sender, entered_receiver) = oneshot::channel();
        let (resume_sender, resume_receiver) = oneshot::channel();
        *lock_unpoisoned(&self.pause) = Some((entered_sender, resume_receiver));
        (entered_receiver, resume_sender)
    }

    async fn before_change(&self) -> Result<(), CredentialError> {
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
        let pause = lock_unpoisoned(&self.pause).take();
        if let Some((entered_sender, resume_receiver)) = pause {
            entered_sender.send(()).unwrap();
            resume_receiver.await.unwrap();
        }
        Ok(())
    }
}

#[async_trait]
impl CredentialStore for MemoryCredentialStore {
    async fn get(
        &self,
        provider_id: TranslationProviderId,
    ) -> Result<Option<String>, CredentialError> {
        if self.unavailable.load(Ordering::SeqCst) {
            return Err(CredentialError::Unavailable);
        }
        Ok(lock_unpoisoned(&self.values).get(&provider_id).cloned())
    }

    async fn set(
        &self,
        provider_id: TranslationProviderId,
        credential: &str,
    ) -> Result<(), CredentialError> {
        self.before_change().await?;
        lock_unpoisoned(&self.values).insert(provider_id, credential.into());
        Ok(())
    }

    async fn delete(&self, provider_id: TranslationProviderId) -> Result<(), CredentialError> {
        self.before_change().await?;
        lock_unpoisoned(&self.values).remove(&provider_id);
        Ok(())
    }
}

fn lock_unpoisoned<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    match mutex.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    }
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
