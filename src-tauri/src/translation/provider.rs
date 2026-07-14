use async_trait::async_trait;
use reqwest::{Response, StatusCode};

pub use super::baidu::BaiduTranslationProvider;
pub use super::google::GoogleTranslationProvider;
pub use super::libretranslate::LibreTranslateProvider;
pub use super::microsoft::MicrosoftTranslationProvider;
pub use super::openai::{OpenAiTranslationProvider, OPENAI_TRANSLATION_SYSTEM_PROMPT};

#[derive(Debug, Clone, Copy)]
pub struct TranslationRequest<'a> {
    pub target_language: &'a str,
    pub title: Option<&'a str>,
    pub body: &'a str,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TranslationResult {
    pub translated_body: String,
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum TranslationError {
    #[error("translation provider is not configured")]
    Unconfigured,
    #[error("translation provider rejected authentication")]
    Authentication,
    #[error("translation provider rate limited the request")]
    RateLimited { retry_after_seconds: Option<u64> },
    #[error("translation provider is temporarily unavailable")]
    Transient,
    #[error("translation provider endpoint was not found")]
    NotFound,
    #[error("translation provider request timed out")]
    Timeout,
    #[error("translation provider could not be reached")]
    Network,
    #[error("translation provider returned HTTP status {status}")]
    Http { status: u16 },
    #[error("translation request is invalid")]
    InvalidRequest,
    #[error("translation provider returned an invalid response")]
    Provider,
}

#[async_trait]
pub trait TranslationProvider: Send + Sync {
    async fn translate(&self, request: TranslationRequest<'_>) -> Result<TranslationResult, TranslationError>;
}

pub struct UnconfiguredTranslationProvider;

#[async_trait]
impl TranslationProvider for UnconfiguredTranslationProvider {
    async fn translate(&self, _request: TranslationRequest<'_>) -> Result<TranslationResult, TranslationError> {
        Err(TranslationError::Unconfigured)
    }
}

pub(crate) struct InvalidConfigurationTranslationProvider {
    error: TranslationError,
}

impl InvalidConfigurationTranslationProvider {
    pub(crate) fn new(error: TranslationError) -> Self { Self { error } }
}

#[async_trait]
impl TranslationProvider for InvalidConfigurationTranslationProvider {
    async fn translate(&self, _request: TranslationRequest<'_>) -> Result<TranslationResult, TranslationError> {
        Err(self.error.clone())
    }
}

pub(crate) async fn checked(response: Result<Response, reqwest::Error>) -> Result<Response, TranslationError> {
    let response = response.map_err(|error| {
        if error.is_timeout() { TranslationError::Timeout } else { TranslationError::Network }
    })?;
    let status = response.status();
    if status.is_success() { return Ok(response); }
    match status {
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => Err(TranslationError::Authentication),
        StatusCode::NOT_FOUND => Err(TranslationError::NotFound),
        StatusCode::TOO_MANY_REQUESTS => Err(TranslationError::RateLimited {
            retry_after_seconds: response.headers().get(reqwest::header::RETRY_AFTER)
                .and_then(|value| value.to_str().ok()).and_then(|value| value.parse().ok()),
        }),
        status => Err(TranslationError::Http { status: status.as_u16() }),

    }
}
