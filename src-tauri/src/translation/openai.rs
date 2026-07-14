use super::provider::{checked, TranslationError, TranslationProvider, TranslationRequest, TranslationResult};
use async_trait::async_trait;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue, AUTHORIZATION};
use serde::{Deserialize, Serialize};

pub const OPENAI_TRANSLATION_SYSTEM_PROMPT: &str =
    "Translate the user content into Simplified Chinese. Return only the translation. Preserve Markdown, code blocks, links, version numbers, and proper-noun structure.";

pub struct OpenAiTranslationProvider {
    client: reqwest::Client,
    endpoint: reqwest::Url,
    model: String,
    headers: HeaderMap,
}

impl OpenAiTranslationProvider {
    pub fn new(
        client: reqwest::Client,
        base_url: String,
        model: String,
        api_key: Option<String>,
        headers: Vec<(String, String)>,
    ) -> Result<Self, TranslationError> {
        let mut endpoint = reqwest::Url::parse(base_url.trim_end_matches('/'))
            .map_err(|_| TranslationError::InvalidRequest)?;
        if !matches!(endpoint.scheme(), "http" | "https")
            || !endpoint.has_host()
            || !endpoint.username().is_empty()
            || endpoint.password().is_some()
            || endpoint.query().is_some()
            || endpoint.fragment().is_some()
        {
            return Err(TranslationError::InvalidRequest);
        }
        endpoint
            .path_segments_mut()
            .map_err(|_| TranslationError::InvalidRequest)?
            .pop_if_empty()
            .extend(["chat", "completions"]);

        let mut request_headers = HeaderMap::new();
        if let Some(api_key) = api_key {
            let mut authorization = HeaderValue::from_str(&format!("Bearer {api_key}"))
                .map_err(|_| TranslationError::InvalidRequest)?;
            authorization.set_sensitive(true);
            request_headers.insert(AUTHORIZATION, authorization);
        }
        for (name, value) in headers {
            let name = HeaderName::from_bytes(name.as_bytes())
                .map_err(|_| TranslationError::InvalidRequest)?;
            let mut value = HeaderValue::from_str(&value)
                .map_err(|_| TranslationError::InvalidRequest)?;
            value.set_sensitive(true);
            request_headers.insert(name, value);
        }
        Ok(Self {
            client,
            endpoint,
            model,
            headers: request_headers,
        })
    }
}

#[derive(Serialize)]
struct ChatRequest<'a> {
    model: &'a str,
    stream: bool,
    messages: [ChatMessage<'a>; 2],
}

#[derive(Serialize)]
struct ChatMessage<'a> {
    role: &'static str,
    content: &'a str,
}

#[derive(Deserialize)]
struct ChatResponse {
    choices: Vec<ChatChoice>,
}

#[derive(Deserialize)]
struct ChatChoice {
    message: ChatResponseMessage,
}

#[derive(Deserialize)]
struct ChatResponseMessage {
    content: String,
}

#[async_trait]
impl TranslationProvider for OpenAiTranslationProvider {
    async fn translate(
        &self,
        request: TranslationRequest<'_>,
    ) -> Result<TranslationResult, TranslationError> {
        let payload = ChatRequest {
            model: &self.model,
            stream: false,
            messages: [
                ChatMessage {
                    role: "system",
                    content: OPENAI_TRANSLATION_SYSTEM_PROMPT,
                },
                ChatMessage {
                    role: "user",
                    content: request.body,
                },
            ],
        };
        let response = checked(
            self.client
                .post(self.endpoint.clone())
                .headers(self.headers.clone())
                .json(&payload)
                .send()
                .await,
        )
        .await?
        .json::<ChatResponse>()
        .await
        .map_err(|error| {
            if error.is_timeout() { TranslationError::Timeout } else { TranslationError::Provider }
        })?;
        let translated_body = response
            .choices
            .into_iter()
            .next()
            .map(|choice| choice.message.content)
            .ok_or(TranslationError::Provider)?;
        let translated_body = translated_body.trim();
        if translated_body.is_empty() {
            return Err(TranslationError::Provider);
        }
        Ok(TranslationResult {
            translated_body: translated_body.to_owned(),
        })
    }
}
