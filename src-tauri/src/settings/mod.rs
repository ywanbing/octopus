pub mod credentials;

use crate::db::repository::Repository;
use crate::runtime::RuntimeServices;
use credentials::{CredentialError, CredentialStore};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::sync::{Mutex, RwLock};
use url::Url;
use uuid::Uuid;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TranslationProviderId { LibreTranslate, Baidu, Google, Microsoft }

impl TranslationProviderId {
    pub const ALL: [Self; 4] = [Self::LibreTranslate, Self::Baidu, Self::Google, Self::Microsoft];
    pub fn as_str(self) -> &'static str {
        match self { Self::LibreTranslate => "libretranslate", Self::Baidu => "baidu", Self::Google => "google", Self::Microsoft => "microsoft" }
    }
    pub fn requires_credential(self) -> bool { self != Self::LibreTranslate }
}

impl TryFrom<&str> for TranslationProviderId {
    type Error = String;
    fn try_from(value: &str) -> Result<Self, Self::Error> {
        match value { "libretranslate" => Ok(Self::LibreTranslate), "baidu" => Ok(Self::Baidu), "google" => Ok(Self::Google), "microsoft" => Ok(Self::Microsoft), other => Err(format!("unsupported translation provider: {other}")) }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MirrorSetting { pub id: String, pub name: String, pub url_template: String, pub enabled: bool, pub sort_order: i64 }

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MirrorSettingInput { pub id: Option<String>, pub name: String, pub url_template: String, pub enabled: bool }

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TranslationProviderRecord { pub provider_id: TranslationProviderId, pub endpoint: Option<String>, pub app_id: Option<String>, pub project_id: Option<String>, pub region: Option<String> }

impl TranslationProviderRecord {
    pub fn default_for(provider_id: TranslationProviderId) -> Self {
        Self { provider_id, endpoint: (provider_id == TranslationProviderId::LibreTranslate).then(|| "https://libretranslate.com".into()), app_id: None, project_id: None, region: None }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SettingsRecord { pub proxy_url: Option<String>, pub download_directory: Option<String>, pub mirrors: Vec<MirrorSetting>, pub active_translation_provider: TranslationProviderId, pub translation_providers: Vec<TranslationProviderRecord> }

impl Default for SettingsRecord {
    fn default() -> Self { Self { proxy_url: None, download_directory: None, mirrors: Vec::new(), active_translation_provider: TranslationProviderId::LibreTranslate, translation_providers: TranslationProviderId::ALL.into_iter().map(TranslationProviderRecord::default_for).collect() } }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranslationProviderInput { pub provider_id: TranslationProviderId, pub endpoint: Option<String>, pub app_id: Option<String>, pub project_id: Option<String>, pub region: Option<String>, pub credential: Option<String>, pub clear_credential: bool }


#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveNetworkSettingsRequest { pub proxy_url: Option<String> }

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveDownloadSettingsRequest { pub download_directory: String }

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveMirrorSettingsRequest { pub mirrors: Vec<MirrorSettingInput> }

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveTranslationSettingsRequest {
    pub active_translation_provider: TranslationProviderId,
    pub translation_providers: Vec<TranslationProviderInput>,
}


#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum CredentialStatus { Missing, Configured, Unavailable }

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TranslationProviderView { pub provider_id: TranslationProviderId, pub endpoint: Option<String>, pub app_id: Option<String>, pub project_id: Option<String>, pub region: Option<String>, pub credential_status: CredentialStatus }

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsView { pub proxy_url: Option<String>, pub download_directory: Option<String>, pub mirrors: Vec<MirrorSetting>, pub active_translation_provider: TranslationProviderId, pub translation_providers: Vec<TranslationProviderView> }

#[derive(Debug, thiserror::Error)]
pub enum SettingsError {
    #[error("invalid settings: {0}")]
    InvalidSettings(String),
    #[error("system download directory is unavailable")]
    DownloadDirectoryUnavailable,
    #[error("credential store unavailable")]
    CredentialStoreUnavailable,
    #[error("settings save failed")]
    SettingsSaveFailed,
    #[error("settings rollback failed")]
    SettingsRollbackFailed,
}

impl SettingsError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::InvalidSettings(_) => "invalid_settings",
            Self::DownloadDirectoryUnavailable => "download_directory_unavailable",
            Self::CredentialStoreUnavailable => "credential_store_unavailable",
            Self::SettingsSaveFailed => "settings_save_failed",
            Self::SettingsRollbackFailed => "settings_rollback_failed",
        }
    }
}

pub fn resolve_download_directory(
    configured: Option<&str>,
    system_download_directory: Option<&Path>,
) -> Result<PathBuf, SettingsError> {
    configured
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .or_else(|| system_download_directory.map(Path::to_path_buf))
        .ok_or(SettingsError::DownloadDirectoryUnavailable)
}

pub fn resolve_settings_download_directory(
    mut view: SettingsView,
    system_download_directory: Option<&Path>,
) -> Result<SettingsView, SettingsError> {
    let directory = resolve_download_directory(
        view.download_directory.as_deref(),
        system_download_directory,
    )?;
    view.download_directory = Some(directory.to_string_lossy().into_owned());
    Ok(view)
}

#[derive(Clone)]
enum CredentialSnapshot { Available(Option<String>), Unavailable }

struct CredentialChange { provider: TranslationProviderId, previous: Option<String> }

pub async fn get_settings(repo: &Repository, store: &Arc<dyn CredentialStore>) -> Result<SettingsView, SettingsError> {
    let record = repo.get_settings().await.map_err(|_| SettingsError::SettingsSaveFailed)?;
    let snapshots = snapshot_credentials(store).await;
    Ok(view_from(&record, &snapshots))
}


pub async fn save_network_settings<S: CredentialStore + ?Sized>(
    repo: &Repository,
    runtime: &Arc<RwLock<RuntimeServices>>,
    store: &Arc<S>,
    save_lock: &Arc<Mutex<()>>,
    request: SaveNetworkSettingsRequest,
) -> Result<SettingsView, SettingsError> {
    let _guard = save_lock.lock().await;
    let mut record = repo.get_settings().await.map_err(|_| SettingsError::SettingsSaveFailed)?;
    record.proxy_url = validate_proxy_url(request.proxy_url.as_deref()).map_err(SettingsError::InvalidSettings)?;
    persist_settings_candidate(repo, runtime, store, record, HashMap::new()).await
}

pub async fn save_download_settings<S: CredentialStore + ?Sized>(
    repo: &Repository,
    runtime: &Arc<RwLock<RuntimeServices>>,
    store: &Arc<S>,
    save_lock: &Arc<Mutex<()>>,
    request: SaveDownloadSettingsRequest,
) -> Result<SettingsView, SettingsError> {
    let _guard = save_lock.lock().await;
    let mut record = repo.get_settings().await.map_err(|_| SettingsError::SettingsSaveFailed)?;
    record.download_directory = Some(validate_download_directory(&request.download_directory)?);
    persist_settings_candidate(repo, runtime, store, record, HashMap::new()).await
}


pub async fn save_mirror_settings<S: CredentialStore + ?Sized>(
    repo: &Repository,
    runtime: &Arc<RwLock<RuntimeServices>>,
    store: &Arc<S>,
    save_lock: &Arc<Mutex<()>>,
    request: SaveMirrorSettingsRequest,
) -> Result<SettingsView, SettingsError> {
    let _guard = save_lock.lock().await;
    let mut record = repo.get_settings().await.map_err(|_| SettingsError::SettingsSaveFailed)?;
    record.mirrors = validate_mirrors(request.mirrors)?;
    persist_settings_candidate(repo, runtime, store, record, HashMap::new()).await
}

pub async fn save_translation_settings<S: CredentialStore + ?Sized>(
    repo: &Repository,
    runtime: &Arc<RwLock<RuntimeServices>>,
    store: &Arc<S>,
    save_lock: &Arc<Mutex<()>>,
    request: SaveTranslationSettingsRequest,
) -> Result<SettingsView, SettingsError> {
    let _guard = save_lock.lock().await;
    let mut record = repo.get_settings().await.map_err(|_| SettingsError::SettingsSaveFailed)?;
    let (active, providers, deltas) = validate_translation(request)?;
    record.active_translation_provider = active;
    record.translation_providers = providers;
    persist_settings_candidate(repo, runtime, store, record, deltas).await
}

async fn persist_settings_candidate<S: CredentialStore + ?Sized>(
    repo: &Repository,
    runtime: &Arc<RwLock<RuntimeServices>>,
    store: &Arc<S>,
    record: SettingsRecord,
    deltas: HashMap<TranslationProviderId, Option<String>>,
) -> Result<SettingsView, SettingsError> {
    let snapshots = snapshot_credentials(store).await;

    for provider in deltas.keys() {
        if matches!(snapshots.get(provider), Some(CredentialSnapshot::Unavailable)) {
            return Err(SettingsError::CredentialStoreUnavailable);
        }
    }

    let mut effective = HashMap::new();
    for provider in TranslationProviderId::ALL {
        if let Some(CredentialSnapshot::Available(Some(value))) = snapshots.get(&provider) { effective.insert(provider, value.clone()); }
        if let Some(Some(value)) = deltas.get(&provider) { effective.insert(provider, value.clone()); }
        if matches!(deltas.get(&provider), Some(None)) { effective.remove(&provider); }
    }
    if record.active_translation_provider.requires_credential() && !effective.contains_key(&record.active_translation_provider) {
        return Err(if matches!(snapshots.get(&record.active_translation_provider), Some(CredentialSnapshot::Unavailable)) { SettingsError::CredentialStoreUnavailable } else { SettingsError::InvalidSettings("active translation provider requires a credential".into()) });
    }
    let active_config = record.translation_providers.iter().find(|provider| provider.provider_id == record.active_translation_provider)
        .ok_or_else(|| SettingsError::InvalidSettings("active translation provider configuration is missing".into()))?;
    match record.active_translation_provider {
        TranslationProviderId::LibreTranslate if active_config.endpoint.is_none() => return Err(SettingsError::InvalidSettings("LibreTranslate endpoint is required".into())),
        TranslationProviderId::Baidu if active_config.app_id.is_none() => return Err(SettingsError::InvalidSettings("Baidu App ID is required".into())),
        TranslationProviderId::Google if active_config.project_id.is_none() => return Err(SettingsError::InvalidSettings("Google Project ID is required".into())),
        _ => {}
    }

    let coordinator = { runtime.read().await.translation_coordinator() };
    let candidate = RuntimeServices::build_with_coordinator(&record, effective, coordinator).map_err(|error| SettingsError::InvalidSettings(error.to_string()))?;
    let mut applied = Vec::new();
    for provider in TranslationProviderId::ALL {
        let Some(delta) = deltas.get(&provider) else { continue };
        let previous = match snapshots.get(&provider) { Some(CredentialSnapshot::Available(value)) => value.clone(), _ => return Err(SettingsError::CredentialStoreUnavailable) };
        let result = match delta { Some(value) => store.set(provider, value).await, None => store.delete(provider).await };
        if let Err(error) = result {
            if rollback_credentials(store, applied).await.is_err() { return Err(SettingsError::SettingsRollbackFailed); }
            return Err(match error { CredentialError::Unavailable => SettingsError::CredentialStoreUnavailable, CredentialError::Operation(_) => SettingsError::SettingsSaveFailed });
        }
        applied.push(CredentialChange { provider, previous });
    }

    if repo.persist_settings(&record).await.is_err() {
        return Err(if rollback_credentials(store, applied).await.is_err() { SettingsError::SettingsRollbackFailed } else { SettingsError::SettingsSaveFailed });
    }
    *runtime.write().await = candidate;

    let mut final_snapshots = snapshots;
    for (provider, delta) in deltas { final_snapshots.insert(provider, CredentialSnapshot::Available(delta)); }
    Ok(view_from(&record, &final_snapshots))
}

async fn snapshot_credentials<S: CredentialStore + ?Sized>(store: &Arc<S>) -> HashMap<TranslationProviderId, CredentialSnapshot> {
    let mut snapshots = HashMap::new();
    for provider in TranslationProviderId::ALL {
        snapshots.insert(provider, match store.get(provider).await { Ok(value) => CredentialSnapshot::Available(value), Err(_) => CredentialSnapshot::Unavailable });
    }
    snapshots
}

async fn rollback_credentials<S: CredentialStore + ?Sized>(store: &Arc<S>, applied: Vec<CredentialChange>) -> Result<(), CredentialError> {
    let mut first_error = None;
    for change in applied.into_iter().rev() {
        let result = match change.previous { Some(value) => store.set(change.provider, &value).await, None => store.delete(change.provider).await };
        if let Err(error) = result {
            if first_error.is_none() { first_error = Some(error); }
        }
    }
    match first_error { Some(error) => Err(error), None => Ok(()) }
}


fn validate_mirrors(inputs: Vec<MirrorSettingInput>) -> Result<Vec<MirrorSetting>, SettingsError> {
    let mut names = HashSet::new();
    let mut mirror_ids = HashSet::new();
    let mut mirrors = Vec::with_capacity(inputs.len());
    for (sort_order, input) in inputs.into_iter().enumerate() {
        let name = input.name.trim().to_owned();
        if name.is_empty() || !names.insert(name.to_lowercase()) { return Err(SettingsError::InvalidSettings("mirror names must be nonempty and unique".into())); }
        let url_template = input.url_template.trim().to_owned();
        if url_template.matches("{url}").count() != 1 { return Err(SettingsError::InvalidSettings("mirror URL must contain exactly one {url}".into())); }
        let canonical = url_template.replace("{url}", "https://example.com/file");
        let parsed = Url::parse(&canonical).map_err(|_| SettingsError::InvalidSettings("mirror URL is invalid".into()))?;
        if !matches!(parsed.scheme(), "http" | "https") { return Err(SettingsError::InvalidSettings("mirror URL must use http or https".into())); }
        let id = input.id.filter(|id| !id.trim().is_empty()).unwrap_or_else(|| Uuid::new_v4().to_string());
        if id == "original" { return Err(SettingsError::InvalidSettings("mirror ID 'original' is reserved".into())); }
        if !mirror_ids.insert(id.clone()) { return Err(SettingsError::InvalidSettings("mirror IDs must be unique".into())); }
        mirrors.push(MirrorSetting { id, name, url_template, enabled: input.enabled, sort_order: sort_order as i64 });
    }
    Ok(mirrors)
}

fn validate_translation(
    request: SaveTranslationSettingsRequest,
) -> Result<
    (
        TranslationProviderId,
        Vec<TranslationProviderRecord>,
        HashMap<TranslationProviderId, Option<String>>,
    ),
    SettingsError,
> {
    let mut seen = HashSet::new();
    let mut providers = Vec::with_capacity(TranslationProviderId::ALL.len());
    let mut deltas = HashMap::new();
    for input in request.translation_providers {
        if !seen.insert(input.provider_id) { return Err(SettingsError::InvalidSettings("translation providers must be unique".into())); }
        if input.clear_credential && input.credential.is_some() { return Err(SettingsError::InvalidSettings("credential cannot be set and cleared together".into())); }
        if let Some(value) = input.credential {
            if value.is_empty() { return Err(SettingsError::InvalidSettings("credential cannot be empty".into())); }
            deltas.insert(input.provider_id, Some(value));
        } else if input.clear_credential { deltas.insert(input.provider_id, None); }
        providers.push(TranslationProviderRecord { provider_id: input.provider_id, endpoint: normalized(input.endpoint), app_id: normalized(input.app_id), project_id: normalized(input.project_id), region: normalized(input.region) });
        if input.provider_id != TranslationProviderId::LibreTranslate && providers.last().is_some_and(|provider| provider.endpoint.is_some()) {
            return Err(SettingsError::InvalidSettings("only LibreTranslate may configure an endpoint".into()));
        }
    }
    if seen.len() != TranslationProviderId::ALL.len() || TranslationProviderId::ALL.iter().any(|provider| !seen.contains(provider)) {
        return Err(SettingsError::InvalidSettings("all translation providers are required".into()));
    }
    providers.sort_by_key(|provider| TranslationProviderId::ALL.iter().position(|id| *id == provider.provider_id).unwrap());
    Ok((request.active_translation_provider, providers, deltas))
}

pub(crate) fn validate_proxy_url(value: Option<&str>) -> Result<Option<String>, String> {
    let Some(value) = value.map(str::trim).filter(|value| !value.is_empty()) else {
        return Ok(None);
    };
    let parsed = Url::parse(value).map_err(|_| "proxy URL is invalid".to_owned())?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("proxy URL must use http or https".to_owned());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("proxy URL cannot include a username or password".to_owned());
    }
    Ok(Some(value.to_owned()))
}

fn validate_download_directory(value: &str) -> Result<String, SettingsError> {
    let path = PathBuf::from(value.trim());
    if path.as_os_str().is_empty() {
        return Err(SettingsError::InvalidSettings(
            "download directory is required".into(),
        ));
    }
    let metadata = fs::metadata(&path).map_err(|_| {
        SettingsError::InvalidSettings(format!(
            "download directory does not exist: {}",
            path.display()
        ))
    })?;
    if !metadata.is_dir() {
        return Err(SettingsError::InvalidSettings(format!(
            "download directory is not a directory: {}",
            path.display()
        )));
    }
    fs::canonicalize(&path)
        .map(|path| path.to_string_lossy().into_owned())
        .map_err(|error| SettingsError::InvalidSettings(format!("invalid download directory: {error}")))
}

fn normalized(value: Option<String>) -> Option<String> { value.map(|value| value.trim().to_owned()).filter(|value| !value.is_empty()) }

fn view_from(record: &SettingsRecord, snapshots: &HashMap<TranslationProviderId, CredentialSnapshot>) -> SettingsView {
    SettingsView {
        proxy_url: record.proxy_url.clone(),
        download_directory: record.download_directory.clone(),
        mirrors: record.mirrors.clone(),
        active_translation_provider: record.active_translation_provider,
        translation_providers: record.translation_providers.iter().map(|provider| TranslationProviderView {
            provider_id: provider.provider_id,
            endpoint: provider.endpoint.clone(), app_id: provider.app_id.clone(), project_id: provider.project_id.clone(), region: provider.region.clone(),
            credential_status: match snapshots.get(&provider.provider_id) { Some(CredentialSnapshot::Available(Some(_))) => CredentialStatus::Configured, Some(CredentialSnapshot::Available(None)) | None => CredentialStatus::Missing, Some(CredentialSnapshot::Unavailable) => CredentialStatus::Unavailable },
        }).collect(),
    }
}
