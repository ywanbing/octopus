use super::CredentialStatus;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TranslationMode {
    Provider,
    Ai,
}

impl TranslationMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Provider => "provider",
            Self::Ai => "ai",
        }
    }
}

impl TryFrom<&str> for TranslationMode {
    type Error = String;

    fn try_from(value: &str) -> Result<Self, Self::Error> {
        match value {
            "provider" => Ok(Self::Provider),
            "ai" => Ok(Self::Ai),
            other => Err(format!("unsupported translation mode: {other}")),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AiHeaderRecord {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AiProfileRecord {
    pub id: String,
    pub name: String,
    pub base_url: String,
    pub model: String,
    pub headers: Vec<AiHeaderRecord>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiHeaderInput {
    pub id: String,
    pub name: String,
    pub value: Option<String>,
    pub clear_value: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiProfileInput {
    pub id: String,
    pub name: String,
    pub base_url: String,
    pub model: String,
    pub api_key: Option<String>,
    pub clear_api_key: bool,
    pub headers: Vec<AiHeaderInput>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TestAiTranslationRequest {
    pub profile: AiProfileInput,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiTranslationTestResult {
    pub latency_ms: u64,
    pub sample: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum AiTranslationTestError {
    #[error("AI translation authentication failed")]
    Authentication,
    #[error("AI translation endpoint was not found")]
    NotFound,
    #[error("AI translation request was rate limited")]
    RateLimited,
    #[error("AI translation request timed out")]
    Timeout,
    #[error("AI translation service could not be reached")]
    Network,
    #[error("AI translation service returned an unexpected HTTP status")]
    Http,
    #[error("AI translation provider returned an invalid response")]
    Provider,
    #[error("AI translation request is invalid")]
    InvalidRequest,
}

impl AiTranslationTestError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::Authentication => "authentication",
            Self::NotFound => "not_found",
            Self::RateLimited => "rate_limited",
            Self::Timeout => "timeout",
            Self::Network => "network",
            Self::Http => "http",
            Self::Provider => "provider",
            Self::InvalidRequest => "invalid_request",
        }
    }
}

impl From<crate::translation::provider::TranslationError> for AiTranslationTestError {
    fn from(error: crate::translation::provider::TranslationError) -> Self {
        use crate::translation::provider::TranslationError;

        match error {
            TranslationError::Authentication => Self::Authentication,
            TranslationError::NotFound => Self::NotFound,
            TranslationError::RateLimited { .. } => Self::RateLimited,
            TranslationError::Timeout => Self::Timeout,
            TranslationError::Network => Self::Network,
            TranslationError::Http { .. } => Self::Http,

            TranslationError::InvalidRequest => Self::InvalidRequest,
            TranslationError::Unconfigured
            | TranslationError::Transient
            | TranslationError::Provider => Self::Provider,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiHeaderView {
    pub id: String,
    pub name: String,
    pub value_status: CredentialStatus,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiProfileView {
    pub id: String,
    pub name: String,
    pub base_url: String,
    pub model: String,
    pub api_key_status: CredentialStatus,
    pub headers: Vec<AiHeaderView>,
}
