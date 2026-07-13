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
