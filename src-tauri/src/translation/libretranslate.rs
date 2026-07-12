use super::provider::{checked, TranslationError, TranslationProvider, TranslationRequest, TranslationResult};
use async_trait::async_trait;
use serde::{Deserialize, Serialize};

pub struct LibreTranslateProvider {
    client: reqwest::Client,
    endpoint: String,
    api_key: Option<String>,
}

impl LibreTranslateProvider {
    pub fn new(client: reqwest::Client, endpoint: String, api_key: Option<String>) -> Self {
        Self { client, endpoint: endpoint.trim_end_matches('/').to_owned(), api_key: api_key.filter(|value| !value.trim().is_empty()) }
    }
}

#[derive(Deserialize)]
struct Language { code: String }
#[derive(Serialize)]
struct TranslateBody<'a> {
    q: &'a str,
    source: &'static str,
    target: &'a str,
    format: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    api_key: Option<&'a str>,
}
#[derive(Deserialize)]
struct TranslateResponse { #[serde(rename = "translatedText")] translated_text: String }

#[async_trait]
impl TranslationProvider for LibreTranslateProvider {
    async fn translate(&self, request: TranslationRequest<'_>) -> Result<TranslationResult, TranslationError> {
        let languages = checked(self.client.get(format!("{}/languages", self.endpoint)).send().await).await?
            .json::<Vec<Language>>().await.map_err(|_| TranslationError::Provider)?;
        let target = ["zh", "zh-CN"].into_iter().find(|candidate| languages.iter().any(|language| language.code == *candidate))
            .ok_or(TranslationError::InvalidRequest)?;
        let payload = TranslateBody { q: request.body, source: "auto", target, format: "text", api_key: self.api_key.as_deref() };
        let response = checked(self.client.post(format!("{}/translate", self.endpoint)).json(&payload).send().await).await?
            .json::<TranslateResponse>().await.map_err(|_| TranslationError::Provider)?;
        Ok(TranslationResult { translated_body: response.translated_text })
    }
}
