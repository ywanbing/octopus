use super::TranslationProviderId;
use async_trait::async_trait;

const SERVICE: &str = "com.ywanbing.octopus.translation";
#[cfg(debug_assertions)]
pub fn debug_credential_service() -> String {
    std::env::var("OCTOPUS_CREDENTIAL_SERVICE")
        .ok()
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| SERVICE.to_owned())
}

#[cfg(not(debug_assertions))]
pub fn debug_credential_service() -> String {
    SERVICE.to_owned()
}

#[derive(Debug, thiserror::Error)]
pub enum CredentialError {
    #[error("credential store unavailable")]
    Unavailable,
    #[error("credential operation failed: {0}")]
    Operation(String),
}

#[async_trait]
pub trait CredentialStore: Send + Sync {
    async fn get(&self, provider_id: TranslationProviderId) -> Result<Option<String>, CredentialError>;
    async fn set(&self, provider_id: TranslationProviderId, credential: &str) -> Result<(), CredentialError>;
    async fn delete(&self, provider_id: TranslationProviderId) -> Result<(), CredentialError>;
}

#[derive(Debug, Clone, Default)]
pub struct KeyringCredentialStore;

impl KeyringCredentialStore {
    pub fn new() -> Self { Self }
}

#[async_trait]
impl CredentialStore for KeyringCredentialStore {
    async fn get(&self, provider_id: TranslationProviderId) -> Result<Option<String>, CredentialError> {
        tokio::task::spawn_blocking(move || {
            let service = debug_credential_service();
            let entry = keyring::Entry::new(&service, provider_id.as_str()).map_err(map_error)?;
            match entry.get_password() {
                Ok(value) => Ok(Some(value)),
                Err(keyring::Error::NoEntry) => Ok(None),
                Err(error) => Err(map_error(error)),
            }
        }).await.map_err(|error| CredentialError::Operation(error.to_string()))?
    }

    async fn set(&self, provider_id: TranslationProviderId, credential: &str) -> Result<(), CredentialError> {
        let credential = credential.to_owned();
        tokio::task::spawn_blocking(move || {
            let service = debug_credential_service();
            let entry = keyring::Entry::new(&service, provider_id.as_str()).map_err(map_error)?;
            entry.set_password(&credential).map_err(map_error)
        }).await.map_err(|error| CredentialError::Operation(error.to_string()))?
    }

    async fn delete(&self, provider_id: TranslationProviderId) -> Result<(), CredentialError> {
        tokio::task::spawn_blocking(move || {
            let service = debug_credential_service();
            let entry = keyring::Entry::new(&service, provider_id.as_str()).map_err(map_error)?;
            match entry.delete_credential() {
                Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
                Err(error) => Err(map_error(error)),
            }
        }).await.map_err(|error| CredentialError::Operation(error.to_string()))?
    }
}

fn map_error(_error: keyring::Error) -> CredentialError {
    CredentialError::Unavailable
}
