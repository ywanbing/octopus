pub mod credentials;
mod translation;

pub use translation::{
    AiHeaderInput, AiHeaderRecord, AiHeaderView, AiProfileInput, AiProfileRecord,
    AiProfileView, AiTranslationTestError, AiTranslationTestResult, TestAiTranslationRequest,
    TranslationMode,
};

use crate::db::repository::Repository;
use crate::runtime::RuntimeServices;
use crate::translation::provider::{OpenAiTranslationProvider, TranslationProvider, TranslationRequest};
use credentials::{credential_keys, CredentialError, CredentialKey, CredentialStore};
use reqwest::header::{HeaderName, HeaderValue};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Instant;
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
pub struct SettingsRecord {
    pub proxy_url: Option<String>,
    pub download_directory: Option<String>,
    pub mirrors: Vec<MirrorSetting>,
    pub translation_mode: TranslationMode,
    pub active_ai_profile_id: Option<String>,
    pub ai_profiles: Vec<AiProfileRecord>,
    pub active_translation_provider: TranslationProviderId,
    pub translation_providers: Vec<TranslationProviderRecord>,
}

impl Default for SettingsRecord {
    fn default() -> Self {
        Self {
            proxy_url: None,
            download_directory: None,
            mirrors: Vec::new(),
            translation_mode: TranslationMode::Provider,
            active_ai_profile_id: None,
            ai_profiles: Vec::new(),
            active_translation_provider: TranslationProviderId::LibreTranslate,
            translation_providers: TranslationProviderId::ALL
                .into_iter()
                .map(TranslationProviderRecord::default_for)
                .collect(),
        }
    }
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
    pub translation_mode: TranslationMode,
    pub active_ai_profile_id: Option<String>,
    pub ai_profiles: Vec<AiProfileInput>,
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
pub struct SettingsView {
    pub proxy_url: Option<String>,
    pub download_directory: Option<String>,
    pub mirrors: Vec<MirrorSetting>,
    pub translation_mode: TranslationMode,
    pub active_ai_profile_id: Option<String>,
    pub ai_profiles: Vec<AiProfileView>,
    pub active_translation_provider: TranslationProviderId,
    pub translation_providers: Vec<TranslationProviderView>,
}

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

struct CredentialChange { key: CredentialKey, previous: Option<String> }

struct ValidatedTranslation {
    translation_mode: TranslationMode,
    active_ai_profile_id: Option<String>,
    ai_profiles: Vec<AiProfileRecord>,
    active_translation_provider: TranslationProviderId,
    translation_providers: Vec<TranslationProviderRecord>,
    credential_deltas: HashMap<CredentialKey, Option<String>>,
}

pub async fn get_settings<S: CredentialStore + ?Sized>(
    repo: &Repository,
    store: &Arc<S>,
    save_lock: &Arc<Mutex<()>>,
) -> Result<SettingsView, SettingsError> {
    let _guard = save_lock.lock().await;
    let record = repo.get_settings().await.map_err(|_| SettingsError::SettingsSaveFailed)?;
    let snapshots = snapshot_credentials(store, &record).await;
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
    let existing = record.clone();
    record.proxy_url = validate_proxy_url(request.proxy_url.as_deref()).map_err(SettingsError::InvalidSettings)?;
    persist_settings_candidate(repo, runtime, store, &existing, record, HashMap::new()).await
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
    let existing = record.clone();
    record.download_directory = Some(validate_download_directory(&request.download_directory)?);
    persist_settings_candidate(repo, runtime, store, &existing, record, HashMap::new()).await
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
    let existing = record.clone();
    record.mirrors = validate_mirrors(request.mirrors)?;
    persist_settings_candidate(repo, runtime, store, &existing, record, HashMap::new()).await
}

pub async fn save_translation_settings<S: CredentialStore + ?Sized>(
    repo: &Repository,
    runtime: &Arc<RwLock<RuntimeServices>>,
    store: &Arc<S>,
    save_lock: &Arc<Mutex<()>>,
    request: SaveTranslationSettingsRequest,
) -> Result<SettingsView, SettingsError> {
    let _guard = save_lock.lock().await;
    let existing = repo.get_settings().await.map_err(|_| SettingsError::SettingsSaveFailed)?;
    let validated = validate_translation(request, &existing)?;
    let mut record = existing.clone();
    record.translation_mode = validated.translation_mode;
    record.active_ai_profile_id = validated.active_ai_profile_id;
    record.ai_profiles = validated.ai_profiles;
    record.active_translation_provider = validated.active_translation_provider;
    record.translation_providers = validated.translation_providers;
    persist_settings_candidate(
        repo,
        runtime,
        store,
        &existing,
        record,
        validated.credential_deltas,
    )
    .await
}

pub async fn test_ai_translation<S: CredentialStore + ?Sized>(
    repo: &Repository,
    runtime: &Arc<RwLock<RuntimeServices>>,
    store: &Arc<S>,
    save_lock: &Arc<Mutex<()>>,
    request: TestAiTranslationRequest,
) -> Result<AiTranslationTestResult, AiTranslationTestError> {
    let provider = draft_ai_provider(repo, runtime, store, save_lock, request, false).await?;
    let started = Instant::now();
    let result = tokio::time::timeout(
        std::time::Duration::from_secs(30),
        provider.translate(TranslationRequest {
            target_language: "zh-CN",
            title: None,
            body: "Hello",
        }),
    ).await.map_err(|_| AiTranslationTestError::Timeout)??;
    let latency_ms = started.elapsed().as_millis().min(u64::MAX as u128) as u64;
    Ok(AiTranslationTestResult {
        latency_ms,
        sample: result.translated_body.chars().take(256).collect(),
    })
}

pub async fn list_ai_models<S: CredentialStore + ?Sized>(
    repo: &Repository,
    runtime: &Arc<RwLock<RuntimeServices>>,
    store: &Arc<S>,
    save_lock: &Arc<Mutex<()>>,
    request: TestAiTranslationRequest,
) -> Result<Vec<String>, AiTranslationTestError> {
    let provider = draft_ai_provider(repo, runtime, store, save_lock, request, true).await?;
    provider.list_models().await.map_err(Into::into)
}

// Snapshot the saved profile, credentials and proxy together, then release the save lock
// before sending a request. A draft must never mutate the keyring or the active registry.
async fn draft_ai_provider<S: CredentialStore + ?Sized>(
    repo: &Repository,
    runtime: &Arc<RwLock<RuntimeServices>>,
    store: &Arc<S>,
    save_lock: &Arc<Mutex<()>>,
    request: TestAiTranslationRequest,
    discovery: bool,
) -> Result<OpenAiTranslationProvider, AiTranslationTestError> {
    let _guard = save_lock.lock().await;
    let existing = repo.get_settings().await.map_err(|_| AiTranslationTestError::Provider)?;
    let mut deltas = HashMap::new();
    let profile = validate_ai_profiles(vec![request.profile], &existing, &mut deltas, discovery)
        .map_err(|_| AiTranslationTestError::InvalidRequest)?
        .pop().ok_or(AiTranslationTestError::InvalidRequest)?;
    let saved = existing.ai_profiles.iter().find(|saved| saved.id == profile.id);
    let api_key_key = CredentialKey::AiApiKey(profile.id.clone());
    let api_key = resolve_test_credential(store, &api_key_key, &deltas, saved.is_some()).await?;
    if api_key.is_some() && !deltas.contains_key(&api_key_key)
        && saved.is_none_or(|saved| saved.base_url != profile.base_url)
    {
        return Err(AiTranslationTestError::InvalidRequest);
    }
    let mut headers = Vec::with_capacity(profile.headers.len());
    for header in profile.headers {
        let key = CredentialKey::AiHeaderValue {
            profile_id: profile.id.clone(),
            header_id: header.id,
        };
        // Validation already bound an inherited header to the same endpoint, ID and name.
        let value = resolve_test_credential(store, &key, &deltas, true).await?
            .ok_or(AiTranslationTestError::InvalidRequest)?;
        headers.push((header.name, value));
    }
    let client = runtime.read().await.network().ai.clone();
    OpenAiTranslationProvider::new(client, profile.base_url, profile.model, api_key, headers)
        .map_err(Into::into)
}

async fn resolve_test_credential<S: CredentialStore + ?Sized>(
    store: &Arc<S>,
    key: &CredentialKey,
    deltas: &HashMap<CredentialKey, Option<String>>,
    was_saved: bool,
) -> Result<Option<String>, AiTranslationTestError> {
    match deltas.get(key) {
        Some(value) => Ok(value.clone()),
        None if was_saved => store
            .get(key)
            .await
            .map_err(|_| AiTranslationTestError::Provider),
        None => Ok(None),
    }
}

async fn persist_settings_candidate<S: CredentialStore + ?Sized>(
    repo: &Repository,
    runtime: &Arc<RwLock<RuntimeServices>>,
    store: &Arc<S>,
    existing: &SettingsRecord,
    record: SettingsRecord,
    deltas: HashMap<CredentialKey, Option<String>>,
) -> Result<SettingsView, SettingsError> {
    let mut keys = credential_keys(existing).into_iter().collect::<HashSet<_>>();
    keys.extend(credential_keys(&record));
    keys.extend(deltas.keys().cloned());
    let snapshots = snapshot_credential_keys(store, keys).await;

    fn libre_endpoint(settings: &SettingsRecord) -> Option<&str> {
        settings.translation_providers.iter()
            .find(|provider| provider.provider_id == TranslationProviderId::LibreTranslate)
            .and_then(|provider| provider.endpoint.as_deref())
    }
    let libre_key = CredentialKey::Provider(TranslationProviderId::LibreTranslate);
    if !deltas.contains_key(&libre_key)
        && matches!(snapshots.get(&libre_key), Some(CredentialSnapshot::Available(Some(_))))
        && libre_endpoint(existing) != libre_endpoint(&record)
    {
        return Err(SettingsError::InvalidSettings(
            "Re-enter or clear the credential for the new LibreTranslate endpoint".into(),
        ));
    }

    // Reject accidental rebinding on save too, including inactive profiles. A stale keyring
    // entry for a newly created profile must not become that profile's credential.
    for profile in &record.ai_profiles {
        let saved = existing.ai_profiles.iter().find(|saved| saved.id == profile.id);
        let key = CredentialKey::AiApiKey(profile.id.clone());
        if !deltas.contains_key(&key) && saved.is_none_or(|saved| saved.base_url != profile.base_url) {
            match snapshots.get(&key) {
                Some(CredentialSnapshot::Available(Some(_))) => {
                    return Err(SettingsError::InvalidSettings(
                        "Re-enter or clear the API key for the new AI endpoint".into(),
                    ));
                }
                Some(CredentialSnapshot::Unavailable) if saved.is_some() => {
                    return Err(SettingsError::CredentialStoreUnavailable);
                }
                _ => {}
            }
        }
    }

    if deltas
        .keys()
        .any(|key| matches!(snapshots.get(key), Some(CredentialSnapshot::Unavailable)))
    {
        return Err(SettingsError::CredentialStoreUnavailable);
    }

    if record.translation_mode == TranslationMode::Ai {
        if let Some(active_profile) = record
            .active_ai_profile_id
            .as_deref()
            .and_then(|active_id| record.ai_profiles.iter().find(|profile| profile.id == active_id))
        {
            let unavailable_active_credential = existing
                .ai_profiles
                .iter()
                .any(|profile| profile.id == active_profile.id)
                .then(|| CredentialKey::AiApiKey(active_profile.id.clone()))
                .into_iter()
                .chain(active_profile.headers.iter().map(|header| {
                    CredentialKey::AiHeaderValue {
                        profile_id: active_profile.id.clone(),
                        header_id: header.id.clone(),
                    }
                }))
                .any(|key| {
                    matches!(snapshots.get(&key), Some(CredentialSnapshot::Unavailable))
                        && !matches!(deltas.get(&key), Some(Some(_)))
                });
            if unavailable_active_credential {
                return Err(SettingsError::CredentialStoreUnavailable);
            }
        }
    }

    let mut effective = snapshots
        .iter()
        .filter_map(|(key, snapshot)| match snapshot {
            CredentialSnapshot::Available(Some(value)) => Some((key.clone(), value.clone())),
            CredentialSnapshot::Available(None) | CredentialSnapshot::Unavailable => None,
        })
        .collect::<HashMap<_, _>>();
    for (key, delta) in &deltas {
        match delta {
            Some(value) => { effective.insert(key.clone(), value.clone()); }
            None => { effective.remove(key); }
        }
    }

    if record.translation_mode == TranslationMode::Provider {
        let active_credential_key = CredentialKey::Provider(record.active_translation_provider);
        if record.active_translation_provider.requires_credential() && !effective.contains_key(&active_credential_key) {
            return Err(if matches!(snapshots.get(&active_credential_key), Some(CredentialSnapshot::Unavailable)) {
                SettingsError::CredentialStoreUnavailable
            } else {
                SettingsError::InvalidSettings("active translation provider requires a credential".into())
            });
        }
        let active_config = record
            .translation_providers
            .iter()
            .find(|provider| provider.provider_id == record.active_translation_provider)
            .ok_or_else(|| SettingsError::InvalidSettings("active translation provider configuration is missing".into()))?;
        match record.active_translation_provider {
            TranslationProviderId::LibreTranslate if active_config.endpoint.is_none() => {
                return Err(SettingsError::InvalidSettings("LibreTranslate endpoint is required".into()));
            }
            TranslationProviderId::Baidu if active_config.app_id.is_none() => {
                return Err(SettingsError::InvalidSettings("Baidu App ID is required".into()));
            }
            TranslationProviderId::Google if active_config.project_id.is_none() => {
                return Err(SettingsError::InvalidSettings("Google Project ID is required".into()));
            }
            _ => {}
        }
    }

    let coordinator = { runtime.read().await.translation_coordinator() };
    let candidate = RuntimeServices::build_with_coordinator(&record, effective, coordinator)
        .map_err(|error| SettingsError::InvalidSettings(error.to_string()))?;
    let mut ordered_deltas = deltas
        .into_iter()
        .map(|(key, value)| (key.account(), key, value))
        .collect::<Vec<_>>();
    ordered_deltas.sort_by(|left, right| left.0.cmp(&right.0));
    let mut applied = Vec::with_capacity(ordered_deltas.len());
    let mut final_snapshots = snapshots.clone();
    for (_, key, delta) in ordered_deltas {
        let previous = match snapshots.get(&key) {
            Some(CredentialSnapshot::Available(value)) => value.clone(),
            Some(CredentialSnapshot::Unavailable) | None => {
                return Err(SettingsError::CredentialStoreUnavailable);
            }
        };
        applied.push(CredentialChange {
            key: key.clone(),
            previous,
        });
        let result = match &delta {
            Some(value) => store.set(&key, value).await,
            None => store.delete(&key).await,
        };
        if let Err(error) = result {
            if rollback_credentials(store, applied).await.is_err() {
                return Err(SettingsError::SettingsRollbackFailed);
            }
            return Err(match error {
                CredentialError::Unavailable => SettingsError::CredentialStoreUnavailable,
                CredentialError::Operation(_) => SettingsError::SettingsSaveFailed,
            });
        }
        final_snapshots.insert(key.clone(), CredentialSnapshot::Available(delta));
    }

    if repo.persist_settings(&record).await.is_err() {
        return Err(if rollback_credentials(store, applied).await.is_err() {
            SettingsError::SettingsRollbackFailed
        } else {
            SettingsError::SettingsSaveFailed
        });
    }
    *runtime.write().await = candidate;
    Ok(view_from(&record, &final_snapshots))
}

async fn snapshot_credentials<S: CredentialStore + ?Sized>(
    store: &Arc<S>,
    settings: &SettingsRecord,
) -> HashMap<CredentialKey, CredentialSnapshot> {
    snapshot_credential_keys(store, credential_keys(settings)).await
}

async fn snapshot_credential_keys<S, I>(
    store: &Arc<S>,
    keys: I,
) -> HashMap<CredentialKey, CredentialSnapshot>
where
    S: CredentialStore + ?Sized,
    I: IntoIterator<Item = CredentialKey>,
{
    let mut snapshots = HashMap::new();
    for key in keys {
        let snapshot = match store.get(&key).await {
            Ok(value) => CredentialSnapshot::Available(value),
            Err(_) => CredentialSnapshot::Unavailable,
        };
        snapshots.insert(key, snapshot);
    }
    snapshots
}

async fn rollback_credentials<S: CredentialStore + ?Sized>(store: &Arc<S>, applied: Vec<CredentialChange>) -> Result<(), CredentialError> {
    let mut first_error = None;
    for change in applied.into_iter().rev() {
        let result = match change.previous { Some(value) => store.set(&change.key, &value).await, None => store.delete(&change.key).await };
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
    existing: &SettingsRecord,
) -> Result<ValidatedTranslation, SettingsError> {
    let mut seen_providers = HashSet::new();
    let mut translation_providers = Vec::with_capacity(TranslationProviderId::ALL.len());
    let mut credential_deltas = HashMap::new();
    for input in request.translation_providers {
        if !seen_providers.insert(input.provider_id) {
            return Err(SettingsError::InvalidSettings("translation providers must be unique".into()));
        }
        if input.clear_credential && input.credential.is_some() {
            return Err(SettingsError::InvalidSettings("credential cannot be set and cleared together".into()));
        }
        let key = CredentialKey::Provider(input.provider_id);
        if let Some(value) = input.credential {
            if value.is_empty() {
                return Err(SettingsError::InvalidSettings("credential cannot be empty".into()));
            }
            credential_deltas.insert(key, Some(value));
        } else if input.clear_credential {
            credential_deltas.insert(key, None);
        }
        translation_providers.push(TranslationProviderRecord {
            provider_id: input.provider_id,
            endpoint: normalized(input.endpoint),
            app_id: normalized(input.app_id),
            project_id: normalized(input.project_id),
            region: normalized(input.region),
        });
        if input.provider_id != TranslationProviderId::LibreTranslate
            && translation_providers.last().is_some_and(|provider| provider.endpoint.is_some())
        {
            return Err(SettingsError::InvalidSettings("only LibreTranslate may configure an endpoint".into()));
        }
    }
    if seen_providers.len() != TranslationProviderId::ALL.len()
        || TranslationProviderId::ALL.iter().any(|provider| !seen_providers.contains(provider))
    {
        return Err(SettingsError::InvalidSettings("all translation providers are required".into()));
    }
    translation_providers.sort_by_key(|provider| {
        TranslationProviderId::ALL
            .iter()
            .position(|id| *id == provider.provider_id)
            .unwrap()
    });

    let ai_profiles = validate_ai_profiles(request.ai_profiles, existing, &mut credential_deltas, false)?;
    if request.translation_mode == TranslationMode::Ai && request.active_ai_profile_id.is_none() {
        return Err(SettingsError::InvalidSettings("AI mode requires an active profile".into()));
    }
    if let Some(active_id) = &request.active_ai_profile_id {
        Uuid::parse_str(active_id)
            .map_err(|_| SettingsError::InvalidSettings("active AI profile ID must be a UUID".into()))?;
        if !ai_profiles.iter().any(|profile| &profile.id == active_id) {
            return Err(SettingsError::InvalidSettings("active AI profile configuration is missing".into()));
        }
    }

    let new_record = SettingsRecord {
        proxy_url: existing.proxy_url.clone(),
        download_directory: existing.download_directory.clone(),
        mirrors: existing.mirrors.clone(),
        translation_mode: request.translation_mode,
        active_ai_profile_id: request.active_ai_profile_id.clone(),
        ai_profiles: ai_profiles.clone(),
        active_translation_provider: request.active_translation_provider,
        translation_providers: translation_providers.clone(),
    };
    let new_keys = credential_keys(&new_record).into_iter().collect::<HashSet<_>>();
    for deleted_key in credential_keys(existing)
        .into_iter()
        .filter(|key| !new_keys.contains(key))
    {
        credential_deltas.insert(deleted_key, None);
    }

    Ok(ValidatedTranslation {
        translation_mode: request.translation_mode,
        active_ai_profile_id: request.active_ai_profile_id,
        ai_profiles,
        active_translation_provider: request.active_translation_provider,
        translation_providers,
        credential_deltas,
    })
}

fn validate_ai_profiles(
    inputs: Vec<AiProfileInput>,
    existing: &SettingsRecord,
    credential_deltas: &mut HashMap<CredentialKey, Option<String>>,
    discovery: bool,
) -> Result<Vec<AiProfileRecord>, SettingsError> {
    let mut profile_ids = HashSet::new();
    let mut profile_names = HashSet::new();
    let mut ai_profiles = Vec::with_capacity(inputs.len());
    for input in inputs {
        let parsed_id = Uuid::parse_str(&input.id)
            .map_err(|_| SettingsError::InvalidSettings("AI profile ID must be a UUID".into()))?;
        if !profile_ids.insert(parsed_id) {
            return Err(SettingsError::InvalidSettings("AI profile IDs must be unique".into()));
        }
        let name = input.name.trim().to_owned();
        if !discovery && (name.is_empty() || !profile_names.insert(name.clone())) {
            return Err(SettingsError::InvalidSettings("AI profile names must be nonempty and unique".into()));
        }
        let base_url = input.base_url.trim();
        let parsed_url = Url::parse(base_url)
            .map_err(|_| SettingsError::InvalidSettings("AI profile base URL is invalid".into()))?;
        if !matches!(parsed_url.scheme(), "http" | "https") || !parsed_url.has_host() {
            return Err(SettingsError::InvalidSettings("AI profile base URL must use http or https".into()));
        }
        if !parsed_url.username().is_empty() || parsed_url.password().is_some() {
            return Err(SettingsError::InvalidSettings("AI profile base URL cannot include a username or password".into()));
        }
        if parsed_url.query().is_some() || parsed_url.fragment().is_some() {
            return Err(SettingsError::InvalidSettings("AI profile base URL cannot include a query or fragment".into()));
        }
        let base_url = base_url.trim_end_matches('/').to_owned();
        let model = input.model.trim().to_owned();
        if !discovery && model.is_empty() {
            return Err(SettingsError::InvalidSettings("AI profile model must be nonempty".into()));
        }
        if input.clear_api_key && input.api_key.is_some() {
            return Err(SettingsError::InvalidSettings("AI API key cannot be set and cleared together".into()));
        }
        let api_key = CredentialKey::AiApiKey(input.id.clone());
        if let Some(value) = input.api_key {
            if value.is_empty() {
                return Err(SettingsError::InvalidSettings("AI API key cannot be empty".into()));
            }
            credential_deltas.insert(api_key, Some(value));
        } else if input.clear_api_key {
            credential_deltas.insert(api_key, None);
        }

        let existing_profile = existing.ai_profiles.iter().find(|profile| profile.id == input.id);
        let mut header_ids = HashSet::new();
        let mut header_names = HashSet::new();
        let mut headers = Vec::with_capacity(input.headers.len());
        for header in input.headers {
            let parsed_header_id = Uuid::parse_str(&header.id)
                .map_err(|_| SettingsError::InvalidSettings("AI header ID must be a UUID".into()))?;
            if !header_ids.insert(parsed_header_id) {
                return Err(SettingsError::InvalidSettings("AI header IDs must be unique within a profile".into()));
            }
            if header.clear_value && header.value.is_some() {
                return Err(SettingsError::InvalidSettings("AI header value cannot be set and cleared together".into()));
            }
            let header_name = header.name.trim().to_owned();
            if header_name.is_empty()
                && !header.clear_value
                && header.value.as_deref().is_none_or(str::is_empty)
            {
                continue;
            }
            if header_name.is_empty() {
                return Err(SettingsError::InvalidSettings("AI header name and value must both be provided".into()));
            }
            let parsed_header_name = HeaderName::from_bytes(header_name.as_bytes())
                .map_err(|_| SettingsError::InvalidSettings("AI header name is invalid".into()))?;
            let canonical_header_name = parsed_header_name.as_str();
            if matches!(canonical_header_name, "host" | "content-length" | "content-type" | "proxy-authorization" | "transfer-encoding") {
                return Err(SettingsError::InvalidSettings("AI header name is protected".into()));
            }
            if !header_names.insert(canonical_header_name.to_owned()) {
                return Err(SettingsError::InvalidSettings("AI header names must be unique".into()));
            }
            let key = CredentialKey::AiHeaderValue {
                profile_id: input.id.clone(),
                header_id: header.id.clone(),
            };
            if let Some(value) = header.value {
                if value.is_empty() {
                    return Err(SettingsError::InvalidSettings("AI header value cannot be empty".into()));
                }
                HeaderValue::from_str(&value)
                    .map_err(|_| SettingsError::InvalidSettings("AI header value is invalid".into()))?;
                credential_deltas.insert(key, Some(value));
            } else if header.clear_value {
                credential_deltas.insert(key, None);
                continue;
            } else if existing_profile.is_none_or(|profile| {
                profile.base_url != base_url || !profile.headers.iter().any(|saved| {
                    saved.id == header.id && saved.name.eq_ignore_ascii_case(&header_name)
                })
            }) {
                return Err(SettingsError::InvalidSettings(
                    "Provide a value for each new header or changed AI endpoint or header name".into(),
                ));
            }
            headers.push(AiHeaderRecord { id: header.id, name: header_name });
        }
        ai_profiles.push(AiProfileRecord {
            id: input.id,
            name,
            base_url,
            model,
            headers,
        });
    }
    Ok(ai_profiles)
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

fn credential_status(snapshots: &HashMap<CredentialKey, CredentialSnapshot>, key: CredentialKey) -> CredentialStatus {
    match snapshots.get(&key) {
        Some(CredentialSnapshot::Available(Some(_))) => CredentialStatus::Configured,
        Some(CredentialSnapshot::Available(None)) | None => CredentialStatus::Missing,
        Some(CredentialSnapshot::Unavailable) => CredentialStatus::Unavailable,
    }
}

fn view_from(record: &SettingsRecord, snapshots: &HashMap<CredentialKey, CredentialSnapshot>) -> SettingsView {
    SettingsView {
        proxy_url: record.proxy_url.clone(),
        download_directory: record.download_directory.clone(),
        mirrors: record.mirrors.clone(),
        translation_mode: record.translation_mode,
        active_ai_profile_id: record.active_ai_profile_id.clone(),
        ai_profiles: record
            .ai_profiles
            .iter()
            .map(|profile| AiProfileView {
                id: profile.id.clone(),
                name: profile.name.clone(),
                base_url: profile.base_url.clone(),
                model: profile.model.clone(),
                api_key_status: credential_status(snapshots, CredentialKey::AiApiKey(profile.id.clone())),
                headers: profile
                    .headers
                    .iter()
                    .map(|header| AiHeaderView {
                        id: header.id.clone(),
                        name: header.name.clone(),
                        value_status: credential_status(snapshots, CredentialKey::AiHeaderValue { profile_id: profile.id.clone(), header_id: header.id.clone() }),
                    })
                    .collect(),
            })
            .collect(),
        active_translation_provider: record.active_translation_provider,
        translation_providers: record.translation_providers.iter().map(|provider| TranslationProviderView {
            provider_id: provider.provider_id,
            endpoint: provider.endpoint.clone(), app_id: provider.app_id.clone(), project_id: provider.project_id.clone(), region: provider.region.clone(),
            credential_status: credential_status(snapshots, CredentialKey::Provider(provider.provider_id)),
        }).collect(),
    }
}
