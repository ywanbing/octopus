pub mod db;
pub mod downloads;
pub mod network;
pub mod providers;
pub mod sync;
pub mod runtime;
pub mod settings;
pub mod translation;

use db::models::{GroupView, ProjectView, ReleaseView};
use db::repository::Repository;
use providers::SourceKind;
use runtime::RuntimeServices;
use serde::Serialize;
use settings::credentials::{CredentialStore, KeyringCredentialStore, RuntimeCredentials};
use std::sync::Arc;
use sync::SystemClock;
use tauri::Manager;
use tokio::sync::{Mutex, RwLock};

#[derive(Debug, Serialize)]
pub struct CommandError { code: String, message: String }
impl CommandError { fn new(code: &str, message: impl Into<String>) -> Self { Self { code: code.into(), message: message.into() } } }
impl From<db::repository::RepositoryError> for CommandError { fn from(value: db::repository::RepositoryError) -> Self { Self::new("database_error", value.to_string()) } }
impl From<settings::SettingsError> for CommandError { fn from(value: settings::SettingsError) -> Self { Self::new(value.code(), value.to_string()) } }
impl From<settings::AiTranslationTestError> for CommandError { fn from(value: settings::AiTranslationTestError) -> Self { Self::new(value.code(), value.to_string()) } }
impl From<downloads::DownloadError> for CommandError { fn from(value: downloads::DownloadError) -> Self { Self::new(value.code(), value.to_string()) } }
impl From<translation::TranslationCommandError> for CommandError {
    fn from(value: translation::TranslationCommandError) -> Self {
        let code = match value.code.as_str() {
            "source_changed" => "translation_source_changed",
            _ => "translation_failed",
        };
        Self::new(code, value.message)
    }
}

#[derive(Clone)]
pub struct AppState {
    repo: Repository,
    runtime: Arc<RwLock<RuntimeServices>>,
    credential_store: Arc<dyn CredentialStore>,
    settings_save_lock: Arc<Mutex<()>>,
    clock: Arc<dyn sync::Clock>,
}

#[tauri::command]
async fn list_groups(state: tauri::State<'_, AppState>) -> Result<Vec<GroupView>, CommandError> { state.repo.list_groups().await.map_err(Into::into) }
#[tauri::command]
async fn create_group(name: String, state: tauri::State<'_, AppState>) -> Result<GroupView, CommandError> { state.repo.create_group(name.trim()).await.map_err(Into::into) }
#[tauri::command]
async fn add_project(group_id: String, source: String, owner: String, repo: String, state: tauri::State<'_, AppState>) -> Result<ProjectView, CommandError> {
    let source = SourceKind::try_from(source.as_str()).map_err(|_| CommandError::new("invalid_source", "来源只能是 github 或 gitee"))?;
    if owner.trim().is_empty() || repo.trim().is_empty() { return Err(CommandError::new("invalid_repository", "owner 和 repo 不能为空")); }
    state.repo.add_or_move_project(&group_id, source, owner.trim(), repo.trim()).await.map_err(Into::into)
}
#[tauri::command]
async fn sync_project(project_id: String, state: tauri::State<'_, AppState>) -> Result<ProjectView, CommandError> {
    let uuid = project_id.parse().map_err(|_| CommandError::new("invalid_project_id", "项目 ID 无效"))?;
    let providers = { state.runtime.read().await.providers() };
    let _ = sync::sync_project(uuid, &state.repo, &providers, state.clock.as_ref()).await;
    state.repo.project_view(&project_id).await.map_err(Into::into)
}
#[tauri::command]
async fn list_releases(project_id: String, state: tauri::State<'_, AppState>) -> Result<Vec<ReleaseView>, CommandError> { state.repo.list_releases(&project_id).await.map_err(Into::into) }
#[tauri::command]
async fn get_release(release_id: String, state: tauri::State<'_, AppState>) -> Result<ReleaseView, CommandError> { state.repo.get_release(&release_id).await.map_err(Into::into) }
#[tauri::command]
async fn move_project(project_id: String, group_id: String, state: tauri::State<'_, AppState>) -> Result<ProjectView, CommandError> { state.repo.move_project(&project_id, &group_id).await.map_err(Into::into) }
#[tauri::command]
async fn translate_release(release_id: String, state: tauri::State<'_, AppState>) -> Result<ReleaseView, CommandError> {
    let registry = { state.runtime.read().await.translation_registry() };
    translation::translate_release(&state.repo, &registry, &release_id, state.clock.as_ref()).await.map_err(Into::into)
}
#[tauri::command]
async fn retranslate_release(release_id: String, state: tauri::State<'_, AppState>) -> Result<ReleaseView, CommandError> {
    let registry = { state.runtime.read().await.translation_registry() };
    translation::retranslate_release(&state.repo, &registry, &release_id, state.clock.as_ref()).await.map_err(Into::into)
}
#[tauri::command]
async fn download_asset(asset_id: String, source_id: String, destination: String, state: tauri::State<'_, AppState>) -> Result<downloads::DownloadResult, CommandError> {
    let repo = state.repo.clone();
    let clients = { state.runtime.read().await.network().clone() };
    downloads::download_asset(&repo, &clients, &asset_id, &source_id, destination).await.map_err(Into::into)
}

#[tauri::command]
async fn get_settings(state: tauri::State<'_, AppState>) -> Result<settings::SettingsView, CommandError> {
    settings::get_settings(&state.repo, &state.credential_store, &state.settings_save_lock).await.map_err(Into::into)
}


#[tauri::command]
async fn save_network_settings(request: settings::SaveNetworkSettingsRequest, state: tauri::State<'_, AppState>) -> Result<settings::SettingsView, CommandError> {
    settings::save_network_settings(&state.repo, &state.runtime, &state.credential_store, &state.settings_save_lock, request).await.map_err(Into::into)
}

#[tauri::command]
async fn save_mirror_settings(request: settings::SaveMirrorSettingsRequest, state: tauri::State<'_, AppState>) -> Result<settings::SettingsView, CommandError> {
    settings::save_mirror_settings(&state.repo, &state.runtime, &state.credential_store, &state.settings_save_lock, request).await.map_err(Into::into)
}

#[tauri::command]
async fn save_translation_settings(request: settings::SaveTranslationSettingsRequest, state: tauri::State<'_, AppState>) -> Result<settings::SettingsView, CommandError> {
    settings::save_translation_settings(&state.repo, &state.runtime, &state.credential_store, &state.settings_save_lock, request).await.map_err(Into::into)
}


#[tauri::command]
async fn test_ai_translation(request: settings::TestAiTranslationRequest, state: tauri::State<'_, AppState>) -> Result<settings::AiTranslationTestResult, CommandError> {
    settings::test_ai_translation(&state.repo, &state.runtime, &state.credential_store, &state.settings_save_lock, request).await.map_err(Into::into)
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let handle = app.handle().clone();
            tauri::async_runtime::block_on(async move {
                let repo = db::init(&handle).await.expect("failed to initialize database");
                let credential_store: Arc<dyn CredentialStore> = Arc::new(KeyringCredentialStore::new());
                let settings = repo.get_settings().await.expect("failed to load settings");
                let credentials = RuntimeCredentials::load(&settings, credential_store.as_ref()).await;
                let runtime = RuntimeServices::build_from_startup(&settings, credentials).expect("failed to build runtime services");
                app.manage(AppState { repo, runtime: Arc::new(RwLock::new(runtime)), credential_store, settings_save_lock: Arc::new(Mutex::new(())), clock: Arc::new(SystemClock) });
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![list_groups, create_group, add_project, sync_project, list_releases, get_release, move_project, translate_release, retranslate_release, download_asset, get_settings, save_network_settings, save_mirror_settings, save_translation_settings, test_ai_translation])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;
    use httpmock::prelude::*;
    use settings::credentials::{credential_keys, CredentialError, CredentialKey, RuntimeCredentials};
    use settings::{AiHeaderRecord, AiProfileRecord, TranslationMode};
    use std::collections::HashMap;
    use std::sync::atomic::{AtomicUsize, Ordering};

    enum StartupCredentialRead {
        Present(String),
        Unavailable,
    }

    #[derive(Default)]
    struct StartupCredentialStore {
        reads: AtomicUsize,
        outcomes: HashMap<CredentialKey, StartupCredentialRead>,
    }

    impl StartupCredentialStore {
        fn with_outcome(key: CredentialKey, outcome: StartupCredentialRead) -> Self {
            Self {
                reads: AtomicUsize::new(0),
                outcomes: HashMap::from([(key, outcome)]),
            }
        }

        fn with_outcomes(outcomes: HashMap<CredentialKey, StartupCredentialRead>) -> Self {
            Self {
                reads: AtomicUsize::new(0),
                outcomes,
            }
        }

        fn read_count(&self) -> usize {
            self.reads.load(Ordering::SeqCst)
        }
    }

    #[async_trait::async_trait]
    impl CredentialStore for StartupCredentialStore {
        async fn get(&self, key: &CredentialKey) -> Result<Option<String>, CredentialError> {
            self.reads.fetch_add(1, Ordering::SeqCst);
            match self.outcomes.get(key) {
                Some(StartupCredentialRead::Present(value)) => Ok(Some(value.clone())),
                Some(StartupCredentialRead::Unavailable) => Err(CredentialError::Unavailable),
                None => Ok(None),
            }
        }

        async fn set(&self, _key: &CredentialKey, _value: &str) -> Result<(), CredentialError> {
            unreachable!("startup credential loading never writes")
        }

        async fn delete(&self, _key: &CredentialKey) -> Result<(), CredentialError> {
            unreachable!("startup credential loading never deletes")
        }
    }

    fn startup_ai_settings(base_url: String, profile_id: &str) -> settings::SettingsRecord {
        let mut settings = settings::SettingsRecord::default();
        settings.translation_mode = TranslationMode::Ai;
        settings.active_ai_profile_id = Some(profile_id.into());
        settings.ai_profiles = vec![AiProfileRecord {
            id: profile_id.into(),
            name: "Startup AI".into(),
            base_url,
            model: "gpt-4.1-mini".into(),
            headers: vec![],
        }];
        settings
    }

    fn startup_translation_request() -> translation::provider::TranslationRequest<'static> {
        translation::provider::TranslationRequest {
            target_language: "zh-CN",
            title: None,
            body: "body",
        }
    }

    #[tokio::test]
    async fn startup_ai_api_key_read_error_is_unconfigured_without_http() {
        let server = MockServer::start_async().await;
        let request = server
            .mock_async(|when, then| {
                when.method(POST).path("/v1/chat/completions");
                then.status(200).json_body(serde_json::json!({
                    "choices": [{ "message": { "content": "must not be returned" } }]
                }));
            })
            .await;
        let profile_id = "startup-unavailable-key";
        let mut settings = startup_ai_settings(format!("{}/v1", server.base_url()), profile_id);
        settings.ai_profiles[0].headers = vec![AiHeaderRecord {
            id: "workspace".into(),
            name: "X-Workspace".into(),
        }];
        let store = StartupCredentialStore::with_outcomes(HashMap::from([
            (
                CredentialKey::Provider(settings::TranslationProviderId::Google),
                StartupCredentialRead::Unavailable,
            ),
            (
                CredentialKey::AiApiKey(profile_id.into()),
                StartupCredentialRead::Unavailable,
            ),
            (
                CredentialKey::AiHeaderValue {
                    profile_id: profile_id.into(),
                    header_id: "workspace".into(),
                },
                StartupCredentialRead::Present("octopus".into()),
            ),
        ]));

        let credentials = RuntimeCredentials::load(&settings, &store).await;
        let runtime = RuntimeServices::build_from_startup(&settings, credentials).unwrap();
        let error = runtime
            .translations()
            .active_provider()
            .translate(startup_translation_request())
            .await
            .unwrap_err();

        assert_eq!(error, translation::provider::TranslationError::Unconfigured);
        assert_eq!(store.read_count(), credential_keys(&settings).len());
        request.assert_hits_async(0).await;
    }

    #[tokio::test]
    async fn startup_ai_api_key_observed_missing_sends_keyless_request() {
        let server = MockServer::start_async().await;
        let request = server
            .mock_async(|when, then| {
                when.method(POST).path("/v1/chat/completions");
                then.status(200).json_body(serde_json::json!({
                    "choices": [{ "message": { "content": "keyless response" } }]
                }));
            })
            .await;
        let authorization = server
            .mock_async(|when, then| {
                when.method(POST)
                    .path("/v1/chat/completions")
                    .header_exists("authorization");
                then.status(500);
            })
            .await;
        let profile_id = "startup-keyless";
        let settings = startup_ai_settings(format!("{}/v1", server.base_url()), profile_id);
        let store = StartupCredentialStore::default();

        let credentials = RuntimeCredentials::load(&settings, &store).await;
        let runtime = RuntimeServices::build_from_startup(&settings, credentials).unwrap();
        let result = runtime
            .translations()
            .active_provider()
            .translate(startup_translation_request())
            .await
            .unwrap();

        assert_eq!(result.translated_body, "keyless response");
        request.assert_hits_async(1).await;
        authorization.assert_hits_async(0).await;
    }

    #[tokio::test]
    async fn startup_ai_api_key_observed_present_sends_authorization() {
        let server = MockServer::start_async().await;
        let request = server
            .mock_async(|when, then| {
                when.method(POST)
                    .path("/v1/chat/completions")
                    .header("authorization", "Bearer startup-secret");
                then.status(200).json_body(serde_json::json!({
                    "choices": [{ "message": { "content": "authorized response" } }]
                }));
            })
            .await;
        let profile_id = "startup-present-key";
        let settings = startup_ai_settings(format!("{}/v1", server.base_url()), profile_id);
        let store = StartupCredentialStore::with_outcome(
            CredentialKey::AiApiKey(profile_id.into()),
            StartupCredentialRead::Present("startup-secret".into()),
        );

        let credentials = RuntimeCredentials::load(&settings, &store).await;
        let runtime = RuntimeServices::build_from_startup(&settings, credentials).unwrap();
        let result = runtime
            .translations()
            .active_provider()
            .translate(startup_translation_request())
            .await
            .unwrap();

        assert_eq!(result.translated_body, "authorized response");
        request.assert_hits_async(1).await;
    }

    #[test]
    fn test_ai_translation_command_maps_stable_error_codes() {
        for (error, expected) in [
            (settings::AiTranslationTestError::Authentication, "authentication"),
            (settings::AiTranslationTestError::NotFound, "not_found"),
            (settings::AiTranslationTestError::RateLimited, "rate_limited"),
            (settings::AiTranslationTestError::Timeout, "timeout"),
            (settings::AiTranslationTestError::Network, "network"),
            (settings::AiTranslationTestError::Http, "http"),

            (settings::AiTranslationTestError::Provider, "provider"),
            (settings::AiTranslationTestError::InvalidRequest, "invalid_request"),
        ] {
            let command_error: CommandError = error.into();
            assert_eq!(command_error.code, expected);
        }
    }

    #[test]
    fn test_ai_translation_is_a_tauri_command() {
        let _command_name = __tauri_command_name_test_ai_translation!();
    }
}
