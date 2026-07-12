use super::provider::{checked, TranslationError, TranslationProvider, TranslationRequest, TranslationResult};
use async_trait::async_trait;
use serde::{Deserialize, Serialize};

pub struct GoogleTranslationProvider { client: reqwest::Client, endpoint: String, project_id: String, api_key: String }
impl GoogleTranslationProvider {
    pub fn new(client: reqwest::Client, endpoint: String, project_id: String, api_key: String) -> Self {
        Self { client, endpoint: endpoint.trim_end_matches('/').to_owned(), project_id, api_key }
    }
}
#[derive(Serialize)]
struct GoogleBody<'a> {
    contents: [&'a str; 1],
    #[serde(rename = "targetLanguageCode")] target_language_code: &'a str,
    #[serde(rename = "mimeType")] mime_type: &'static str,
}
#[derive(Deserialize)]
struct GoogleTranslation { #[serde(rename = "translatedText")] translated_text: String }
#[derive(Deserialize)]
struct GoogleResponse { translations: Vec<GoogleTranslation> }

#[async_trait]
impl TranslationProvider for GoogleTranslationProvider {
    async fn translate(&self, request: TranslationRequest<'_>) -> Result<TranslationResult, TranslationError> {
        let payload = GoogleBody { contents: [request.body], target_language_code: request.target_language, mime_type: "text/plain" };
        let builder = self.client
            .post(format!("{}/v3/projects/{}/locations/global:translateText", self.endpoint, self.project_id))
            .query(&[("key", self.api_key.as_str())]);
        let response = checked(builder.json(&payload).send().await).await?
            .json::<GoogleResponse>().await.map_err(|_| TranslationError::Provider)?;
        let translated_body = response.translations.into_iter().next().map(|item| item.translated_text).ok_or(TranslationError::Provider)?;
        Ok(TranslationResult { translated_body })
    }
}
