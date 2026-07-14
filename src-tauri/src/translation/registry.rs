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
    coordinator: TranslationCoordinator,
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
                    let active = settings
                        .active_ai_profile_id
                        .as_deref()
                        .and_then(|profile_id| {
                            settings.ai_profiles.iter().find(|profile| profile.id == profile_id)
                        })
                        .filter(|profile| {
                            !profile.base_url.trim().is_empty() && !profile.model.trim().is_empty()
                        })
                        .map(|profile| {
                            let api_key_key = CredentialKey::AiApiKey(profile.id.clone());
                            if unavailable_credentials.contains(&api_key_key) {
                                return Arc::new(InvalidConfigurationTranslationProvider::new(
                                    TranslationError::Unconfigured,
                                )) as Arc<dyn TranslationProvider>;
                            }
                            let api_key = credentials
                                .get(&api_key_key)
                                .cloned();
                            let headers = profile
                                .headers
                                .iter()
                                .map(|header| {
                                    credentials
                                        .get(&CredentialKey::AiHeaderValue {
                                            profile_id: profile.id.clone(),
                                            header_id: header.id.clone(),
                                        })
                                        .map(|value| (header.name.clone(), value.clone()))
                                })
                                .collect::<Option<Vec<_>>>();
                            let Some(headers) = headers else {
                                return Arc::new(InvalidConfigurationTranslationProvider::new(
                                    TranslationError::Unconfigured,
                                )) as Arc<dyn TranslationProvider>;
                            };
                            match OpenAiTranslationProvider::new(
                                ai_client,
                                profile.base_url.clone(),
                                profile.model.clone(),
                                api_key,
                                headers,
                            ) {
                                Ok(provider) => Arc::new(provider) as Arc<dyn TranslationProvider>,
                                Err(error) => Arc::new(InvalidConfigurationTranslationProvider::new(error)),
                            }
                        })
                        .unwrap_or_else(|| Arc::new(UnconfiguredTranslationProvider));
                    (active_id, active)
                }
            };
        Self { active_id, active, coordinator }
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
        Self { active_id: active_id.as_str().to_owned(), active, coordinator }
    }
    pub fn active_provider_id(&self) -> &str { &self.active_id }
    pub fn active_provider(&self) -> Arc<dyn TranslationProvider> { self.active.clone() }
    pub(crate) fn coordinator(&self) -> TranslationCoordinator { self.coordinator.clone() }
    pub(crate) async fn acquire_release(&self, release_id: &str) -> TranslationLease { self.coordinator.acquire(release_id).await }
}
