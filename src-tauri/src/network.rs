use crate::settings::{validate_proxy_url, MirrorSetting, SettingsRecord};
use std::time::Duration;

/// Maximum total AI request duration, including reading the complete response body.
pub const AI_REQUEST_TIMEOUT: Duration = Duration::from_secs(5 * 60);

/// Explicit routing only: never let environment proxy settings affect a probe or download.
pub(crate) fn client_builder(proxy_url: Option<&str>) -> Result<reqwest::ClientBuilder, NetworkError> {
    let mut builder = reqwest::Client::builder().no_proxy();
    if let Some(proxy) = validate_proxy_url(proxy_url).map_err(NetworkError::Invalid)? {
        builder = builder.proxy(reqwest::Proxy::all(proxy)
            .map_err(|_| NetworkError::Invalid("invalid proxy".into()))?);
    }
    Ok(builder)
}

#[derive(Debug)]
pub(crate) enum BodyError {
    Timeout,
    Invalid,
}

/// Content-Length is optional and cannot be trusted as a limit for streamed bodies.
pub(crate) async fn bounded_body(mut response: reqwest::Response, limit: usize) -> Result<Vec<u8>, BodyError> {
    if response.content_length().is_some_and(|length| length > limit as u64) {
        return Err(BodyError::Invalid);
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|error| {
        if error.is_timeout() { BodyError::Timeout } else { BodyError::Invalid }
    })? {
        if chunk.len() > limit - body.len() {
            return Err(BodyError::Invalid);
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

#[cfg(test)]
#[tokio::test]
async fn streamed_body_limit_applies_without_content_length() {
    use std::io::{Read, Write};
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    let server = std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        let mut request = [0_u8; 4096];
        let _ = stream.read(&mut request).unwrap();
        stream.write_all(b"HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\nconnection: close\r\n\r\n4\r\n1234\r\n1\r\n5\r\n0\r\n\r\n").unwrap();
    });
    let response = client_builder(None).unwrap().build().unwrap()
        .get(format!("http://{address}/")).timeout(Duration::from_secs(5)).send().await.unwrap();
    assert!(matches!(bounded_body(response, 4).await, Err(BodyError::Invalid)));
    server.join().unwrap();
}

#[derive(Debug, thiserror::Error)]
pub enum NetworkError {
    #[error("invalid network settings: {0}")]
    Invalid(String),
}

#[derive(Clone)]
pub struct MirrorClient {
    pub mirror: MirrorSetting,
    pub client: reqwest::Client,
}

#[derive(Clone)]
pub struct NetworkClients {
    pub canonical: reqwest::Client,
    pub ai: reqwest::Client,
    pub no_proxy: reqwest::Client,
    pub mirrors: Vec<MirrorClient>,
}

impl NetworkClients {
    pub fn build(settings: &SettingsRecord) -> Result<Self, NetworkError> {
        Self::build_with_ai_timeout(settings, AI_REQUEST_TIMEOUT)
    }

    /// The AI client is the redirect-disabled variant of the canonical proxy route.
    /// It has no default credentials; callers attach those per request only.
    pub(crate) fn canonical_no_redirect(&self) -> reqwest::Client {
        self.ai.clone()
    }

    fn build_with_ai_timeout(
        settings: &SettingsRecord,
        ai_timeout: Duration,
    ) -> Result<Self, NetworkError> {
        let canonical = client_builder(settings.proxy_url.as_deref())?
            .redirect(reqwest::redirect::Policy::custom(|attempt| {
                // Never forward GitHub API credentials on a downgrade or host/port change.
                if attempt.previous().first().is_some_and(|first| {
                    // API asset downloads also start at api.github.com, but are unauthenticated
                    // and must still be allowed to redirect to the download CDN.
                    crate::providers::github::is_api_url(first)
                        && (first.path().ends_with("/releases") || first.path().ends_with("/tags"))
                        && !crate::providers::github::is_api_url(attempt.url())
                }) {
                    attempt.stop()
                } else {
                    reqwest::redirect::Policy::default().redirect(attempt)
                }
            }))
            .build()
            .map_err(|error| NetworkError::Invalid(error.to_string()))?;
        let ai = client_builder(settings.proxy_url.as_deref())?
            .redirect(reqwest::redirect::Policy::none())
            .timeout(ai_timeout)
            .read_timeout(ai_timeout)
            .build()
            .map_err(|error| NetworkError::Invalid(error.to_string()))?;
        let no_proxy = reqwest::Client::builder()
            .no_proxy()
            .build()
            .map_err(|error| NetworkError::Invalid(error.to_string()))?;
        let mirrors = settings
            .mirrors
            .iter()
            .cloned()
            .map(|mirror| MirrorClient {
                mirror,
                client: no_proxy.clone(),
            })
            .collect();
        Ok(Self {
            canonical,
            ai,
            no_proxy,
            mirrors,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::time::Duration;

    #[test]
    fn default_ai_timeout_allows_slow_long_release_translation() {
        assert!(AI_REQUEST_TIMEOUT >= Duration::from_secs(5 * 60));
    }

    #[tokio::test]
    async fn ai_client_applies_total_timeout_to_response_body() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut request = [0_u8; 4096];
            let _ = stream.read(&mut request).unwrap();
            stream
                .write_all(
                    b"HTTP/1.1 200 OK\r\ncontent-length: 100\r\nconnection: close\r\n\r\npartial",
                )
                .unwrap();
            stream.flush().unwrap();
            std::thread::sleep(Duration::from_millis(500));
        });
        let clients = NetworkClients::build_with_ai_timeout(
            &SettingsRecord::default(),
            Duration::from_millis(100),
        )
        .unwrap();

        let response = clients
            .ai
            .get(format!("http://{address}/stall"))
            .send()
            .await
            .unwrap();
        let error = response.bytes().await.unwrap_err();
        server.join().unwrap();

        assert!(error.is_timeout(), "{error:?}");
    }
}
