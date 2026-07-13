pub mod db;
pub mod downloads;
pub mod download_manager;
pub mod network;
pub mod providers;
pub mod sync;
pub mod runtime;
pub mod settings;
pub mod translation;

use db::models::{DownloadStatus, DownloadTaskView, GroupView, ProjectView, ReleaseView};
use db::repository::{Repository, RepositoryError};
use download_manager::{DownloadManager, DownloadManagerError, DownloadNotifier};
use network::NetworkClients;
use providers::SourceKind;
use runtime::RuntimeServices;
use serde::Serialize;
use settings::credentials::{CredentialStore, KeyringCredentialStore};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use sync::SystemClock;
use tauri::{Emitter, Manager};
use tauri_plugin_opener::OpenerExt;
use tokio::sync::{Mutex, RwLock};

#[derive(Debug, Serialize)]
pub struct CommandError { code: String, message: String }
impl CommandError { fn new(code: &str, message: impl Into<String>) -> Self { Self { code: code.into(), message: message.into() } } }
impl From<db::repository::RepositoryError> for CommandError { fn from(value: db::repository::RepositoryError) -> Self { Self::new("database_error", value.to_string()) } }
impl From<settings::SettingsError> for CommandError { fn from(value: settings::SettingsError) -> Self { Self::new(value.code(), value.to_string()) } }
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
    settings::resolve_settings_download_directory(view, state.system_download_directory.as_deref()).map_err(Into::into)
}

async fn refresh_download_network(state: &AppState) {
    let clients = state.runtime.read().await.network().clone();
    *state.download_network.write().await = clients;
}

async fn require_effective_download_directory(state: &AppState) -> Result<(), CommandError> {
    let configured = state.repo.get_settings().await?.download_directory;
    settings::resolve_download_directory(
        configured.as_deref(),
        state.system_download_directory.as_deref(),
    )?;
    Ok(())
}

#[tauri::command]
async fn get_settings(state: tauri::State<'_, AppState>) -> Result<settings::SettingsView, CommandError> {
    let view = settings::get_settings(&state.repo, &state.credential_store).await?;
    resolved_settings(&state, view)
}

#[tauri::command]
async fn save_network_settings(request: settings::SaveNetworkSettingsRequest, state: tauri::State<'_, AppState>) -> Result<settings::SettingsView, CommandError> {
    let _command_guard = state.settings_command_lock.lock().await;
    require_effective_download_directory(&state).await?;
    let view = settings::save_network_settings(&state.repo, &state.runtime, &state.credential_store, &state.settings_save_lock, request).await?;
    refresh_download_network(&state).await;
    resolved_settings(&state, view)
}

#[tauri::command]
async fn save_mirror_settings(request: settings::SaveMirrorSettingsRequest, state: tauri::State<'_, AppState>) -> Result<settings::SettingsView, CommandError> {
    let _command_guard = state.settings_command_lock.lock().await;
    require_effective_download_directory(&state).await?;
    let view = settings::save_mirror_settings(&state.repo, &state.runtime, &state.credential_store, &state.settings_save_lock, request).await?;
    refresh_download_network(&state).await;
    resolved_settings(&state, view)
}

#[tauri::command]
async fn save_translation_settings(request: settings::SaveTranslationSettingsRequest, state: tauri::State<'_, AppState>) -> Result<settings::SettingsView, CommandError> {
    let _command_guard = state.settings_command_lock.lock().await;
    require_effective_download_directory(&state).await?;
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

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let handle = app.handle().clone();
            tauri::async_runtime::block_on(async move {
                let repo = db::init(&handle).await.expect("failed to initialize database");
                let credential_store: Arc<dyn CredentialStore> = Arc::new(KeyringCredentialStore::new());
                let persisted_settings = repo.get_settings().await.expect("failed to load settings");
                let system_directory = handle.path().download_dir().ok();

                let mut credentials = HashMap::new();
                for provider in settings::TranslationProviderId::ALL {
                    if let Ok(Some(value)) = credential_store.get(provider).await {
                        credentials.insert(provider, value);
                    }
                }
                let runtime = Arc::new(RwLock::new(
                    RuntimeServices::build(&persisted_settings, credentials)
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
                download_manager
                    .recover_interrupted().await
                    .expect("failed to recover interrupted downloads");

                app.manage(AppState {
                    repo,
                    runtime,
                    download_network,
                    download_manager,
                    system_download_directory: system_directory,
                    credential_store,
                    settings_save_lock: Arc::new(Mutex::new(())),
                    settings_command_lock: Arc::new(Mutex::new(())),
                    clock: Arc::new(SystemClock),
                });
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_groups,
            create_group,
            add_project,
            sync_project,
            list_releases,
            get_release,
            move_project,
            translate_release,
            get_settings,
            save_network_settings,
            save_mirror_settings,
            save_translation_settings,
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
