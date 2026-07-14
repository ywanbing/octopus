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
use settings::credentials::{credential_keys, CredentialKey, CredentialStore, KeyringCredentialStore};
use std::collections::HashMap;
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
                let mut credentials: HashMap<CredentialKey, String> = HashMap::new();
                for key in credential_keys(&settings) {
                    if let Ok(Some(value)) = credential_store.get(&key).await { credentials.insert(key, value); }
                }
                let runtime = RuntimeServices::build(&settings, credentials).expect("failed to build runtime services");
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

    #[test]
    fn test_ai_translation_command_maps_stable_error_codes() {
        for (error, expected) in [
            (settings::AiTranslationTestError::Authentication, "authentication"),
            (settings::AiTranslationTestError::NotFound, "not_found"),
            (settings::AiTranslationTestError::RateLimited, "rate_limited"),
            (settings::AiTranslationTestError::Timeout, "timeout"),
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
