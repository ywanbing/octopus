use super::provider::{
    BaiduTranslationProvider, GoogleTranslationProvider, InvalidConfigurationTranslationProvider,
    LibreTranslateProvider, MicrosoftTranslationProvider, OpenAiTranslationProvider, TranslationError,
    TranslationProvider, UnconfiguredTranslationProvider,
};
use crate::settings::{
    credentials::CredentialKey, SettingsRecord, TranslationMode, TranslationProviderId,
};
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};
use tokio::sync::{Mutex as AsyncMutex, OwnedMutexGuard};
use uuid::Uuid;

#[derive(Clone, Default)]
pub struct TranslationCoordinator {
    inner: Arc<CoordinatorInner>,
}

#[derive(Default)]
struct CoordinatorInner {
    locks: Mutex<HashMap<String, Arc<AsyncMutex<()>>>>,
}

pub(crate) struct TranslationLease {
    coordinator: TranslationCoordinator,
    release_id: String,
    lock: Arc<AsyncMutex<()>>,
    guard: Option<OwnedMutexGuard<()>>,
}

impl TranslationCoordinator {
    pub(crate) async fn acquire(&self, release_id: &str) -> TranslationLease {
        let lock = self.inner.locks.lock().expect("translation coordinator poisoned")
            .entry(release_id.to_owned()).or_default().clone();
        let guard = lock.clone().lock_owned().await;
        TranslationLease { coordinator: self.clone(), release_id: release_id.to_owned(), lock, guard: Some(guard) }
    }
}

impl Drop for TranslationLease {
    fn drop(&mut self) {
        drop(self.guard.take());
        let mut locks = self.coordinator.inner.locks.lock().expect("translation coordinator poisoned");
        if Arc::strong_count(&self.lock) == 2
            && locks.get(&self.release_id).is_some_and(|current| Arc::ptr_eq(current, &self.lock))
        {
            locks.remove(&self.release_id);
        }
    }
}

#[derive(Clone)]
pub struct TranslationRegistry {
    active_id: String,
    active: Arc<dyn TranslationProvider>,
    ai: Result<Arc<OpenAiTranslationProvider>, TranslationError>,
    coordinator: TranslationCoordinator,
}

fn configured_ai(
    settings: &SettingsRecord,
    credentials: &HashMap<CredentialKey, String>,
    unavailable: &HashSet<CredentialKey>,
    client: reqwest::Client,
) -> Result<Arc<OpenAiTranslationProvider>, TranslationError> {
    let profile = settings.active_ai_profile_id.as_deref()
        .and_then(|id| settings.ai_profiles.iter().find(|profile| profile.id == id))
        .filter(|profile| !profile.base_url.trim().is_empty() && !profile.model.trim().is_empty())
        .ok_or(TranslationError::Unconfigured)?;
    let key = CredentialKey::AiApiKey(profile.id.clone());
    if unavailable.contains(&key) {
        return Err(TranslationError::Unconfigured);
    }
    let headers = profile.headers.iter().map(|header| {
        credentials.get(&CredentialKey::AiHeaderValue {
            profile_id: profile.id.clone(),
            header_id: header.id.clone(),
        }).map(|value| (header.name.clone(), value.clone()))
            .ok_or(TranslationError::Unconfigured)
    }).collect::<Result<Vec<_>, _>>()?;
    OpenAiTranslationProvider::new(
        client, profile.base_url.clone(), profile.model.clone(), credentials.get(&key).cloned(), headers,
    ).map(Arc::new)
}

impl TranslationRegistry {
    pub fn production(
        settings: &SettingsRecord,
        credentials: &HashMap<CredentialKey, String>,
        provider_client: reqwest::Client,
        ai_client: reqwest::Client,
    ) -> Self {
        Self::production_with_coordinator(
            settings,
            credentials,
            &HashSet::new(),
            provider_client,
            ai_client,
            TranslationCoordinator::default(),
        )
    }

    pub(crate) fn production_with_coordinator(
        settings: &SettingsRecord,
        credentials: &HashMap<CredentialKey, String>,
        unavailable_credentials: &HashSet<CredentialKey>,
        provider_client: reqwest::Client,
        ai_client: reqwest::Client,
        coordinator: TranslationCoordinator,
    ) -> Self {
        let ai = configured_ai(settings, credentials, unavailable_credentials, ai_client);
        let (active_id, active): (String, Arc<dyn TranslationProvider>) =
            match settings.translation_mode {
                TranslationMode::Provider => {
                    let active_id = settings.active_translation_provider;
                    let config = settings
                        .translation_providers
                        .iter()
                        .find(|item| item.provider_id == active_id);
                    let credential = credentials
                        .get(&CredentialKey::Provider(active_id))
                        .cloned();
                    let active: Arc<dyn TranslationProvider> = match (active_id, config) {
                        (TranslationProviderId::LibreTranslate, Some(config))
                            if config.endpoint.as_deref().is_some_and(|value| !value.trim().is_empty()) =>
                        {
                            Arc::new(LibreTranslateProvider::new(
                                provider_client,
                                config.endpoint.clone().unwrap(),
                                credential,
                            ))
                        }
                        (TranslationProviderId::Baidu, Some(config))
                            if config.app_id.as_deref().is_some_and(|value| !value.trim().is_empty())
                                && credential.is_some() =>
                        {
                            Arc::new(BaiduTranslationProvider::new(
                                provider_client,
                                "https://fanyi-api.baidu.com".into(),
                                config.app_id.clone().unwrap(),
                                credential.unwrap(),
                                Uuid::new_v4().simple().to_string(),
                            ))
                        }
                        (TranslationProviderId::Google, Some(config))
                            if config.project_id.as_deref().is_some_and(|value| !value.trim().is_empty())
                                && credential.is_some() =>
                        {
                            Arc::new(GoogleTranslationProvider::new(
                                provider_client,
                                "https://translation.googleapis.com".into(),
                                config.project_id.clone().unwrap(),
                                credential.unwrap(),
                            ))
                        }
                        (TranslationProviderId::Microsoft, Some(config)) if credential.is_some() => {
                            Arc::new(MicrosoftTranslationProvider::new(
                                provider_client,
                                "https://api.cognitive.microsofttranslator.com".into(),
                                credential.unwrap(),
                                config.region.clone(),
                            ))
                        }
                        _ => Arc::new(UnconfiguredTranslationProvider),
                    };
                    (active_id.as_str().to_owned(), active)
                }
                TranslationMode::Ai => {
                    let active_id = settings
                        .active_ai_profile_id
                        .clone()
                        .unwrap_or_else(|| "unconfigured".to_owned());
                    let active: Arc<dyn TranslationProvider> = match &ai {
                        Ok(provider) => provider.clone(),
                        Err(error) => Arc::new(InvalidConfigurationTranslationProvider::new(error.clone())),
                    };
                    (active_id, active)
                }
            };
        Self { active_id, active, ai, coordinator }
    }

    pub fn from_settings(
        settings: &SettingsRecord,
        credentials: HashMap<CredentialKey, String>,
        provider_client: reqwest::Client,
        ai_client: reqwest::Client,
    ) -> Self {
        Self::production(settings, &credentials, provider_client, ai_client)
    }

    pub fn for_tests(active_id: TranslationProviderId, active: Arc<dyn TranslationProvider>) -> Self {
        Self::for_tests_with_coordinator(active_id, active, TranslationCoordinator::default())
    }
    pub fn for_tests_with_coordinator(active_id: TranslationProviderId, active: Arc<dyn TranslationProvider>, coordinator: TranslationCoordinator) -> Self {
        Self { active_id: active_id.as_str().to_owned(), active, ai: Err(TranslationError::Unconfigured), coordinator }
    }
    pub fn active_provider_id(&self) -> &str { &self.active_id }
    pub fn active_provider(&self) -> Arc<dyn TranslationProvider> { self.active.clone() }
    pub(crate) fn ai_provider(&self) -> Result<Arc<OpenAiTranslationProvider>, TranslationError> {
        self.ai.clone()
    }
    pub(crate) fn coordinator(&self) -> TranslationCoordinator { self.coordinator.clone() }
    pub(crate) async fn acquire_release(&self, release_id: &str) -> TranslationLease { self.coordinator.acquire(release_id).await }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::settings::AiProfileRecord;
    use httpmock::prelude::*;

    #[tokio::test]
    async fn summaries_use_only_the_selected_ai_profile_without_switching_translation_mode() {
        let server = MockServer::start_async().await;
        let summary = server.mock_async(|when, then| {
            when.method(POST)
                .path("/v1/chat/completions")
                .header("authorization", "Bearer summary-secret")
                .body_contains("Summarize")
                .body_contains("Fixed startup on Windows")
                .body_contains("summary-model");
            then.status(200).json_body(serde_json::json!({
                "choices": [{"message": {"content": " 修复 Windows 启动问题。 "}}]
            }));
        }).await;
        let mut settings = SettingsRecord::default();
        settings.ai_profiles = vec![AiProfileRecord {
            id: "selected".into(), name: "AI".into(),
            base_url: format!("{}/v1", server.base_url()),
            model: "summary-model".into(), headers: vec![],
        }];
        let credentials = HashMap::from([(
            CredentialKey::AiApiKey("selected".into()), "summary-secret".into(),
        )]);
        let build = |settings: &SettingsRecord| {
            let client = reqwest::Client::builder().no_proxy().build().unwrap();
            TranslationRegistry::production(settings, &credentials, client.clone(), client)
        };
        assert!(matches!(build(&settings).ai_provider(), Err(TranslationError::Unconfigured)));
        settings.active_ai_profile_id = Some("selected".into());
        let registry = build(&settings);
        assert_eq!(registry.active_provider_id(), "libretranslate");
        let ai = registry.ai_provider().unwrap();
        assert_eq!(ai.summarize("  ").await.unwrap_err(), TranslationError::InvalidRequest);
        assert_eq!(ai.summarize("Fixed startup on Windows").await.unwrap(), "修复 Windows 启动问题。");
        summary.assert_hits_async(1).await;
    }
}
