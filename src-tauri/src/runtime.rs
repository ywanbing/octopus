use crate::network::{NetworkClients, NetworkError};
use crate::providers::ProviderRegistry;
use crate::settings::{credentials::{CredentialKey, RuntimeCredentials}, MirrorSetting, SettingsRecord};
use crate::translation::{TranslationCoordinator, TranslationRegistry};
use std::collections::HashMap;

#[derive(Clone)]
pub struct RuntimeServices {
    network: NetworkClients,
    providers: ProviderRegistry,
    translations: TranslationRegistry,
    proxy_url: Option<String>,
    mirrors: Vec<MirrorSetting>,
}

impl RuntimeServices {
    pub fn build(settings: &SettingsRecord, credentials: HashMap<CredentialKey, String>) -> Result<Self, NetworkError> {
        Self::build_with_runtime_credentials(
            settings,
            RuntimeCredentials::observed(credentials),
            TranslationCoordinator::default(),
        )
    }
    pub(crate) fn build_with_coordinator(settings: &SettingsRecord, credentials: HashMap<CredentialKey, String>, coordinator: TranslationCoordinator) -> Result<Self, NetworkError> {
        Self::build_with_runtime_credentials(settings, RuntimeCredentials::observed(credentials), coordinator)
    }
    pub(crate) fn build_from_startup(settings: &SettingsRecord, credentials: RuntimeCredentials) -> Result<Self, NetworkError> {
        Self::build_with_runtime_credentials(settings, credentials, TranslationCoordinator::default())
    }
    fn build_with_runtime_credentials(settings: &SettingsRecord, credentials: RuntimeCredentials, coordinator: TranslationCoordinator) -> Result<Self, NetworkError> {
        let network = NetworkClients::build(settings)?;
        let providers = ProviderRegistry::with_client(network.canonical.clone());
        let translations = TranslationRegistry::production_with_coordinator(settings, credentials.values(), credentials.unavailable(), network.canonical.clone(), network.ai.clone(), coordinator);
        Ok(Self { network, providers, translations, proxy_url: settings.proxy_url.clone(), mirrors: settings.mirrors.clone() })
    }

    pub fn for_tests(settings: &SettingsRecord) -> Result<Self, NetworkError> { Self::build(settings, HashMap::new()) }
    pub fn providers(&self) -> ProviderRegistry { self.providers.clone() }
    pub fn network(&self) -> &NetworkClients { &self.network }
    pub fn translations(&self) -> &TranslationRegistry { &self.translations }
    pub fn translation_registry(&self) -> TranslationRegistry { self.translations.clone() }
    pub(crate) fn translation_coordinator(&self) -> TranslationCoordinator { self.translations.coordinator() }
    pub fn routing_snapshot(&self) -> (Option<String>, Vec<MirrorSetting>, String) {
        (self.proxy_url.clone(), self.mirrors.clone(), self.translations.active_provider_id().to_owned())
    }
}
