use super::provider::{checked, TranslationError, TranslationProvider, TranslationRequest, TranslationResult};
use async_trait::async_trait;
use md5::{Digest, Md5};
use serde::Deserialize;

pub struct BaiduTranslationProvider {
    client: reqwest::Client,
    endpoint: String,
    app_id: String,
    secret: String,
    salt: String,
}

impl BaiduTranslationProvider {
    pub fn new(client: reqwest::Client, endpoint: String, app_id: String, secret: String, salt: String) -> Self {
        Self { client, endpoint: endpoint.trim_end_matches('/').to_owned(), app_id, secret, salt }
    }
}

#[derive(Deserialize)]
struct TranslationItem { dst: String }
#[derive(Deserialize)]
struct BaiduResponse {
    trans_result: Option<Vec<TranslationItem>>,
    error_code: Option<String>,
}

#[async_trait]
impl TranslationProvider for BaiduTranslationProvider {
    async fn translate(&self, request: TranslationRequest<'_>) -> Result<TranslationResult, TranslationError> {
        let signature = format!("{:x}", Md5::digest(format!("{}{}{}{}", self.app_id, request.body, self.salt, self.secret).as_bytes()));
        let form = [("q", request.body), ("from", "auto"), ("to", "zh"), ("appid", self.app_id.as_str()), ("salt", self.salt.as_str()), ("sign", signature.as_str())];
        let response = checked(self.client.post(format!("{}/api/trans/vip/translate", self.endpoint)).form(&form).send().await).await?
            .json::<BaiduResponse>().await.map_err(|_| TranslationError::Provider)?;
        if let Some(code) = response.error_code.as_deref() {
            return Err(match code {
                "52003" | "54001" => TranslationError::Authentication,
                "54003" | "54005" => TranslationError::RateLimited { retry_after_seconds: None },
                "52001" | "52002" => TranslationError::Transient,
                "54000" | "58000" | "58001" => TranslationError::InvalidRequest,
                _ => TranslationError::Provider,
            });
        }
        let translated_body = response.trans_result
            .filter(|items| !items.is_empty())
            .map(|items| items.into_iter().map(|item| item.dst).collect::<Vec<_>>().join("\n"))
            .ok_or(TranslationError::Provider)?;
        Ok(TranslationResult { translated_body })
    }
}
