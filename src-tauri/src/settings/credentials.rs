use super::{SettingsRecord, TranslationProviderId};
use async_trait::async_trait;
use std::collections::{HashMap, HashSet};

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

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum CredentialKey {
    /// Read on demand by the GitHub API only, outside translation settings snapshots.
    GithubToken,
    Provider(TranslationProviderId),
    AiApiKey(String),
    AiHeaderValue { profile_id: String, header_id: String },
}

fn encode_account_component(component: &str) -> String {
    component.replace('%', "%25").replace(':', "%3A")
}

impl CredentialKey {
    pub fn account(&self) -> String {
        match self {
            Self::GithubToken => "github-api-token".into(),
            Self::Provider(id) => id.as_str().to_owned(),
            Self::AiApiKey(profile_id) => {
                format!("ai:{}:api-key", encode_account_component(profile_id))
            }
            Self::AiHeaderValue {
                profile_id,
                header_id,
            } => format!(
                "ai:{}:header:{}",
                encode_account_component(profile_id),
                encode_account_component(header_id)
            ),
        }
    }
}

pub fn credential_keys(settings: &SettingsRecord) -> Vec<CredentialKey> {
    let mut keys = TranslationProviderId::ALL
        .into_iter()
        .map(CredentialKey::Provider)
        .collect::<Vec<_>>();
    for profile in &settings.ai_profiles {
        keys.push(CredentialKey::AiApiKey(profile.id.clone()));
        keys.extend(
            profile
                .headers
                .iter()
                .map(|header| CredentialKey::AiHeaderValue {
                    profile_id: profile.id.clone(),
                    header_id: header.id.clone(),
                }),
        );
    }
    keys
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
    async fn get(&self, key: &CredentialKey) -> Result<Option<String>, CredentialError>;
    async fn set(&self, key: &CredentialKey, value: &str) -> Result<(), CredentialError>;
    async fn delete(&self, key: &CredentialKey) -> Result<(), CredentialError>;
}

#[derive(Debug, Default)]
pub(crate) struct RuntimeCredentials {
    values: HashMap<CredentialKey, String>,
    unavailable: HashSet<CredentialKey>,
}

impl RuntimeCredentials {
    pub(crate) async fn load<S: CredentialStore + ?Sized>(
        settings: &SettingsRecord,
        store: &S,
    ) -> Self {
        let mut credentials = Self::default();
        for key in credential_keys(settings) {
            match store.get(&key).await {
                Ok(Some(value)) => {
                    credentials.values.insert(key, value);
                }
                Ok(None) => {}
                Err(_) => {
                    credentials.unavailable.insert(key);
                }
            }
        }
        credentials
    }

    pub(crate) fn observed(values: HashMap<CredentialKey, String>) -> Self {
        Self {
            values,
            unavailable: HashSet::new(),
        }
    }

    pub(crate) fn values(&self) -> &HashMap<CredentialKey, String> {
        &self.values
    }

    pub(crate) fn unavailable(&self) -> &HashSet<CredentialKey> {
        &self.unavailable
    }
}

#[derive(Debug, Clone, Default)]
pub struct KeyringCredentialStore;

impl KeyringCredentialStore {
    pub fn new() -> Self { Self }
}

#[async_trait]
impl CredentialStore for KeyringCredentialStore {
    async fn get(&self, key: &CredentialKey) -> Result<Option<String>, CredentialError> {
        let account = key.account();
        tokio::task::spawn_blocking(move || {
            let service = debug_credential_service();
            let entry = keyring::Entry::new(&service, &account).map_err(map_error)?;
            match entry.get_password() {
                Ok(value) => Ok(Some(value)),
                Err(keyring::Error::NoEntry) => Ok(None),
                Err(error) => Err(map_error(error)),
            }
        })
        .await
        .map_err(|error| CredentialError::Operation(error.to_string()))?
    }

    async fn set(&self, key: &CredentialKey, value: &str) -> Result<(), CredentialError> {
        let account = key.account();
        let value = value.to_owned();
        tokio::task::spawn_blocking(move || {
            let service = debug_credential_service();
            let entry = keyring::Entry::new(&service, &account).map_err(map_error)?;
            entry.set_password(&value).map_err(map_error)
        })
        .await
        .map_err(|error| CredentialError::Operation(error.to_string()))?
    }

    async fn delete(&self, key: &CredentialKey) -> Result<(), CredentialError> {
        let account = key.account();
        tokio::task::spawn_blocking(move || {
            let service = debug_credential_service();
            let entry = keyring::Entry::new(&service, &account).map_err(map_error)?;
            match entry.delete_credential() {
                Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
                Err(error) => Err(map_error(error)),
            }
        })
        .await
        .map_err(|error| CredentialError::Operation(error.to_string()))?
    }
}

fn map_error(_error: keyring::Error) -> CredentialError {
    CredentialError::Unavailable
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn credential_accounts_keep_legacy_provider_keys_and_scope_ai_secrets() {
        assert_eq!(
            CredentialKey::Provider(TranslationProviderId::Google).account(),
            "google"
        );
        assert_eq!(
            CredentialKey::AiApiKey("profile-a".into()).account(),
            "ai:profile-a:api-key"
        );
        assert_eq!(
            CredentialKey::AiHeaderValue {
                profile_id: "profile-a".into(),
                header_id: "header-b".into(),
            }
            .account(),
            "ai:profile-a:header:header-b"
        );
    }

    #[test]
    fn credential_accounts_are_injective_for_arbitrary_ai_ids() {
        assert_eq!(
            TranslationProviderId::ALL.map(|id| CredentialKey::Provider(id).account()),
            ["libretranslate", "baidu", "google", "microsoft"]
        );

        let api_key = CredentialKey::AiApiKey("p:header:h".into()).account();
        let header_value = CredentialKey::AiHeaderValue {
            profile_id: "p".into(),
            header_id: "h:api-key".into(),
        }
        .account();
        assert_ne!(api_key, header_value);
        assert_eq!(api_key, "ai:p%3Aheader%3Ah:api-key");
        assert_eq!(header_value, "ai:p:header:h%3Aapi-key");

        let profile_boundary = CredentialKey::AiHeaderValue {
            profile_id: "p:header:h".into(),
            header_id: "x".into(),
        }
        .account();
        let header_boundary = CredentialKey::AiHeaderValue {
            profile_id: "p".into(),
            header_id: "h:header:x".into(),
        }
        .account();
        assert_ne!(profile_boundary, header_boundary);
        assert_eq!(profile_boundary, "ai:p%3Aheader%3Ah:header:x");
        assert_eq!(header_boundary, "ai:p:header:h%3Aheader%3Ax");

        assert_ne!(
            CredentialKey::AiApiKey("p:x".into()).account(),
            CredentialKey::AiApiKey("p%3Ax".into()).account()
        );
        assert_eq!(
            CredentialKey::AiApiKey("p:%3A".into()).account(),
            "ai:p%3A%253A:api-key"
        );
    }
}
