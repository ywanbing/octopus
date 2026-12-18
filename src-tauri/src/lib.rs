pub mod db;
pub mod downloads;
pub mod download_manager;
pub mod network;
pub mod providers;
pub mod sync;
pub mod runtime;
pub mod settings;
pub mod translation;
mod desktop;
mod tracking;
mod tools;

use db::models::{DownloadStatus, DownloadTaskView, GroupView, ProjectView, ReleaseView};
use db::repository::{Repository, RepositoryError};
use download_manager::{DownloadManager, DownloadManagerError, DownloadNotifier};
use network::NetworkClients;
use providers::SourceKind;
use runtime::RuntimeServices;
use serde::Serialize;
use settings::credentials::{CredentialStore, KeyringCredentialStore, RuntimeCredentials};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use sync::{SyncManager, SystemClock};
use tauri::{Emitter, Manager};
use tauri_plugin_opener::OpenerExt;
use tokio::sync::{Mutex, RwLock};

#[derive(Debug, Serialize)]
pub struct CommandError { code: String, message: String }
impl CommandError { fn new(code: &str, message: impl Into<String>) -> Self { Self { code: code.into(), message: message.into() } } }
impl From<db::repository::RepositoryError> for CommandError { fn from(value: db::repository::RepositoryError) -> Self { Self::new("database_error", value.to_string()) } }
impl From<settings::SettingsError> for CommandError { fn from(value: settings::SettingsError) -> Self { Self::new(value.code(), value.to_string()) } }
impl From<settings::AiTranslationTestError> for CommandError { fn from(value: settings::AiTranslationTestError) -> Self { Self::new(value.code(), value.to_string()) } }
impl From<downloads::DownloadError> for CommandError { fn from(value: downloads::DownloadError) -> Self { Self::new(value.code(), value.to_string()) } }
impl From<DownloadManagerError> for CommandError { fn from(value: DownloadManagerError) -> Self { Self::new(value.code(), value.to_string()) } }
impl From<translation::TranslationCommandError> for CommandError {
    fn from(value: translation::TranslationCommandError) -> Self {
        let code = match value.code.as_str() {
            "source_changed" => "translation_source_changed",
            _ => "translation_failed",
        };
        Self::new(code, value.message)
    }
}

const DOWNLOAD_CHANGED_EVENT: &str = "download://changed";

struct TauriDownloadNotifier {
    app: tauri::AppHandle,
}

impl DownloadNotifier for TauriDownloadNotifier {
    fn notify(&self, task: DownloadTaskView) {
        let app = &self.app;
        let _ = app.emit(DOWNLOAD_CHANGED_EVENT, task);
    }
}

#[derive(Clone)]
pub struct AppState {
    repo: Repository,
    runtime: Arc<RwLock<RuntimeServices>>,
    download_network: Arc<RwLock<NetworkClients>>,
    download_manager: Arc<DownloadManager>,
    system_download_directory: Option<PathBuf>,
    credential_store: Arc<dyn CredentialStore>,
    settings_save_lock: Arc<Mutex<()>>,
    settings_command_lock: Arc<Mutex<()>>,
    clock: Arc<dyn sync::Clock>,
    sync_manager: SyncManager,
    pending_cleanup: bool,
}

#[tauri::command]
async fn list_groups(state: tauri::State<'_, AppState>) -> Result<Vec<GroupView>, CommandError> { state.repo.list_groups().await.map_err(Into::into) }
#[tauri::command]
async fn create_group(name: String, state: tauri::State<'_, AppState>) -> Result<GroupView, CommandError> { state.repo.create_group(name.trim()).await.map_err(Into::into) }
#[tauri::command]
async fn add_project(group_id: String, source: String, owner: String, repo: String, state: tauri::State<'_, AppState>) -> Result<ProjectView, CommandError> {
    let source = SourceKind::try_from(source.as_str()).map_err(|_| CommandError::new("invalid_source", "来源只能是 github 或 gitee"))?;
    if !tracking::valid_slug(owner.trim()) || !tracking::valid_slug(repo.trim()) {
        return Err(CommandError::new("invalid_repository", "Owner / Repo 格式无效"));
    }
    state.repo.add_or_move_project(&group_id, source, owner.trim(), repo.trim()).await.map_err(Into::into)
}
#[tauri::command]
async fn sync_project(project_id: String, state: tauri::State<'_, AppState>) -> Result<ProjectView, CommandError> {
    let uuid = project_id.parse().map_err(|_| CommandError::new("invalid_project_id", "项目 ID 无效"))?;
    let providers = { state.runtime.read().await.providers() };
    let result = sync::sync_project(
        uuid,
        &state.repo,
        &providers,
        state.clock.as_ref(),
        &state.sync_manager,
    )
    .await;
    // Provider failures have user-facing status and retry metadata in SQLite.
    // Other errors cannot be represented by returning a stale project view.
    if let Err(error) = result {
        if !matches!(error, sync::SyncError::Provider(_)) {
            return Err(CommandError::new("sync_failed", error.to_string()));
        }
    }
    state.repo.project_view(&project_id).await.map_err(Into::into)
}
#[tauri::command]
async fn cancel_sync_project(
    project_id: String,
    state: tauri::State<'_, AppState>,
) -> Result<ProjectView, CommandError> {
    let _: uuid::Uuid = project_id
        .parse()
        .map_err(|_| CommandError::new("invalid_project_id", "项目 ID 无效"))?;
    state
        .sync_manager
        .cancel(&project_id)
        .await
        .map_err(|error| CommandError::new("cancel_sync_failed", error.to_string()))?;
    state.repo.project_view(&project_id).await.map_err(Into::into)
}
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
async fn start_download(asset_id: String, source_id: String, state: tauri::State<'_, AppState>) -> Result<DownloadTaskView, CommandError> {
    state.download_manager.create(&asset_id, &source_id).await.map_err(Into::into)
}

#[tauri::command]
async fn list_downloads(state: tauri::State<'_, AppState>) -> Result<Vec<DownloadTaskView>, CommandError> {
    state.repo.list_download_tasks().await.map_err(Into::into)
}

#[tauri::command]
async fn pause_download(task_id: String, state: tauri::State<'_, AppState>) -> Result<DownloadTaskView, CommandError> {
    state.download_manager.pause(&task_id).await.map_err(Into::into)
}

#[tauri::command]
async fn resume_download(task_id: String, state: tauri::State<'_, AppState>) -> Result<DownloadTaskView, CommandError> {
    state.download_manager.resume(&task_id).await.map_err(Into::into)
}

#[tauri::command]
async fn cancel_download(task_id: String, state: tauri::State<'_, AppState>) -> Result<DownloadTaskView, CommandError> {
    state.download_manager.cancel(&task_id).await.map_err(Into::into)
}

#[tauri::command]
async fn retry_download(task_id: String, state: tauri::State<'_, AppState>) -> Result<DownloadTaskView, CommandError> {
    state.download_manager.retry(&task_id).await.map_err(Into::into)
}

pub async fn resolve_download_folder(
    repo: &Repository,
    system_download_directory: Option<&Path>,
    task_id: Option<&str>,
) -> Result<PathBuf, CommandError> {
    let directory = match task_id {
        None => {
            let configured = repo.get_settings().await?.download_directory;
            settings::resolve_download_directory(
                configured.as_deref(),
                system_download_directory,
            )?
        }
        Some(task_id) => {
            let task: DownloadTaskView = repo.get_download_task(task_id).await.map_err(|error| {
                match error {
                    RepositoryError::NotFound => CommandError::new("download_not_found", "下载任务不存在"),
                    other => other.into(),
                }
            })?.into();
            if task.status != DownloadStatus::Completed {
                return Err(CommandError::new("download_not_completed", "只能打开已完成下载所在目录"));
            }
            PathBuf::from(&task.destination_path)
                .parent()
                .map(Path::to_path_buf)
                .ok_or_else(|| CommandError::new("invalid_download_path", "下载文件没有父目录"))?
        }
    };
    let directory = fs::canonicalize(&directory)
        .map_err(|error| CommandError::new("invalid_download_directory", error.to_string()))?;
    let metadata = fs::metadata(&directory)
        .map_err(|error| CommandError::new("invalid_download_directory", error.to_string()))?;
    if !metadata.is_dir() {
        return Err(CommandError::new(
            "invalid_download_directory",
            format!("not a directory: {}", directory.display()),
        ));
    }
    Ok(directory)
}

#[tauri::command]
async fn open_download_folder(task_id: Option<String>, app: tauri::AppHandle, state: tauri::State<'_, AppState>) -> Result<(), CommandError> {
    let directory = resolve_download_folder(
        &state.repo,
        state.system_download_directory.as_deref(),
        task_id.as_deref(),
    )
    .await?;
    app.opener()
        .open_path(directory.to_string_lossy().into_owned(), None::<&str>)
        .map_err(|error| CommandError::new("open_download_folder_failed", error.to_string()))
}

fn resolved_settings(state: &AppState, view: settings::SettingsView) -> Result<settings::SettingsView, CommandError> {
    // The user must be able to select a folder even if the OS has no Downloads location.
    if view.download_directory.is_none() && state.system_download_directory.is_none() {
        return Ok(view);
    }
    settings::resolve_settings_download_directory(view, state.system_download_directory.as_deref()).map_err(Into::into)
}

async fn refresh_download_network(state: &AppState) {
    let clients = state.runtime.read().await.network().clone();
    *state.download_network.write().await = clients;
}


#[tauri::command]
async fn retranslate_release(release_id: String, state: tauri::State<'_, AppState>) -> Result<ReleaseView, CommandError> {
    let registry = { state.runtime.read().await.translation_registry() };
    translation::retranslate_release(&state.repo, &registry, &release_id, state.clock.as_ref()).await.map_err(Into::into)
}

#[tauri::command]
async fn get_settings(state: tauri::State<'_, AppState>) -> Result<settings::SettingsView, CommandError> {
    let view = settings::get_settings(&state.repo, &state.credential_store, &state.settings_save_lock).await?;
    resolved_settings(&state, view)
}

#[tauri::command]
async fn save_network_settings(request: settings::SaveNetworkSettingsRequest, state: tauri::State<'_, AppState>) -> Result<settings::SettingsView, CommandError> {
    let _command_guard = state.settings_command_lock.lock().await;
    let view = settings::save_network_settings(&state.repo, &state.runtime, &state.credential_store, &state.settings_save_lock, request).await?;
    refresh_download_network(&state).await;
    resolved_settings(&state, view)
}

#[tauri::command]
async fn save_mirror_settings(request: settings::SaveMirrorSettingsRequest, state: tauri::State<'_, AppState>) -> Result<settings::SettingsView, CommandError> {
    let _command_guard = state.settings_command_lock.lock().await;
    let view = settings::save_mirror_settings(&state.repo, &state.runtime, &state.credential_store, &state.settings_save_lock, request).await?;
    refresh_download_network(&state).await;
    resolved_settings(&state, view)
}

#[tauri::command]
async fn save_translation_settings(request: settings::SaveTranslationSettingsRequest, state: tauri::State<'_, AppState>) -> Result<settings::SettingsView, CommandError> {
    let _command_guard = state.settings_command_lock.lock().await;
    let view = settings::save_translation_settings(&state.repo, &state.runtime, &state.credential_store, &state.settings_save_lock, request).await?;
    refresh_download_network(&state).await;
    resolved_settings(&state, view)
}

#[tauri::command]
async fn save_download_settings(request: settings::SaveDownloadSettingsRequest, state: tauri::State<'_, AppState>) -> Result<settings::SettingsView, CommandError> {
    let _command_guard = state.settings_command_lock.lock().await;
    let view = settings::save_download_settings(&state.repo, &state.runtime, &state.credential_store, &state.settings_save_lock, request).await?;
    refresh_download_network(&state).await;
    resolved_settings(&state, view)
}


#[tauri::command]
async fn test_ai_translation(request: settings::TestAiTranslationRequest, state: tauri::State<'_, AppState>) -> Result<settings::AiTranslationTestResult, CommandError> {
    settings::test_ai_translation(&state.repo, &state.runtime, &state.credential_store, &state.settings_save_lock, request).await.map_err(Into::into)
}

#[tauri::command]
fn pending_cleanup(state: tauri::State<'_, AppState>) -> bool {
    state.pending_cleanup
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| desktop::show(app)))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let handle = app.handle().clone();
            tauri::async_runtime::block_on(async move {
                let repo = db::init(&handle).await?;
                tracking::recover_running_jobs(&repo).await?;
                let credential_store: Arc<dyn CredentialStore> = Arc::new(KeyringCredentialStore::new());
                let settings = repo.get_settings().await?;
                let system_directory = handle.path().download_dir().ok();
                let credentials = RuntimeCredentials::load(&settings, credential_store.as_ref()).await;
                let runtime = Arc::new(RwLock::new(
                    RuntimeServices::build_from_startup(&settings, credentials)
                        .expect("failed to build runtime services"),
                ));
                let download_network = Arc::new(RwLock::new(
                    runtime.read().await.network().clone(),
                ));
                let notifier: Arc<dyn DownloadNotifier> = Arc::new(TauriDownloadNotifier {
                    app: handle.clone(),
                });
                let download_manager = DownloadManager::new(
                    repo.clone(),
                    download_network.clone(),
                    notifier,
                    Arc::new(download_manager::SystemClock::default()),
                    system_directory.clone(),
                );
                let pending_cleanup = match download_manager.recover_interrupted().await {
                    Ok(_) => false,
                    Err(DownloadManagerError::RecoveryCleanup(_)) => true,
                    Err(error) => return Err(error),
                };

                app.manage(AppState {
                    pending_cleanup,
                    repo,
                    runtime,
                    download_network,
                    download_manager,
                    system_download_directory: system_directory,
                    credential_store,
                    settings_save_lock: Arc::new(Mutex::new(())),
                    settings_command_lock: Arc::new(Mutex::new(())),
                    clock: Arc::new(SystemClock),
                    sync_manager: SyncManager::new(),
                });
                Ok::<_, DownloadManagerError>(())
            })?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            pending_cleanup,
            desktop::set_tray,
            tools::owner_avatar,
            tools::probe_connection,
            tools::list_ai_models,
            tools::summarize_release,
            tools::github_token,
            tracking::release_feed,
            tracking::mark_read,
            tracking::manage_library,
            tracking::download_sources,
            tracking::import_projects,
            tracking::export_projects,
            list_groups,
            create_group,
            add_project,
            sync_project,
            cancel_sync_project,
            tracking::list_release_summaries,
            get_release,
            move_project,
            translate_release,
            retranslate_release,
            get_settings,
            save_network_settings,
            save_mirror_settings,
            save_translation_settings,
            test_ai_translation,
            start_download,
            list_downloads,
            pause_download,
            resume_download,
            cancel_download,
            retry_download,
            save_download_settings,
            open_download_folder,
        ])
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
