use super::provider::{checked, TranslationError, TranslationProvider, TranslationRequest, TranslationResult};
use async_trait::async_trait;
use serde::{Deserialize, Serialize};

pub struct MicrosoftTranslationProvider { client: reqwest::Client, endpoint: String, key: String, region: Option<String> }
impl MicrosoftTranslationProvider {
    pub fn new(client: reqwest::Client, endpoint: String, key: String, region: Option<String>) -> Self {
        Self { client, endpoint: endpoint.trim_end_matches('/').to_owned(), key, region: region.filter(|value| !value.trim().is_empty()) }
    }
}
#[derive(Serialize)]
struct MicrosoftBody<'a> { text: &'a str }
#[derive(Deserialize)]
struct MicrosoftTranslation { text: String }
#[derive(Deserialize)]
struct MicrosoftResponse { translations: Vec<MicrosoftTranslation> }

#[async_trait]
impl TranslationProvider for MicrosoftTranslationProvider {
    async fn translate(&self, request: TranslationRequest<'_>) -> Result<TranslationResult, TranslationError> {
        let mut builder = self.client.post(format!("{}/translate", self.endpoint))
            .query(&[("api-version", "3.0"), ("to", "zh-Hans")])
            .header("ocp-apim-subscription-key", &self.key)
            .json(&[MicrosoftBody { text: request.body }]);
        if let Some(region) = &self.region { builder = builder.header("ocp-apim-subscription-region", region); }
        let response = checked(builder.send().await).await?
            .json::<Vec<MicrosoftResponse>>().await.map_err(|_| TranslationError::Provider)?;
        let translated_body = response.into_iter().next().and_then(|item| item.translations.into_iter().next()).map(|item| item.text).ok_or(TranslationError::Provider)?;
        Ok(TranslationResult { translated_body })
    }
}
