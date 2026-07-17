use crate::settings::{validate_proxy_url, MirrorSetting, SettingsRecord};
use std::time::Duration;

/// Maximum total AI request duration, including reading the complete response body.
pub const AI_REQUEST_TIMEOUT: Duration = Duration::from_secs(5 * 60);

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

    fn build_with_ai_timeout(
        settings: &SettingsRecord,
        ai_timeout: Duration,
    ) -> Result<Self, NetworkError> {
        let mut canonical = reqwest::Client::builder().no_proxy();
        let mut ai = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(ai_timeout)
            .read_timeout(ai_timeout);
        if let Some(proxy_url) = validate_proxy_url(settings.proxy_url.as_deref())
            .map_err(NetworkError::Invalid)?
        {
            canonical = canonical.proxy(
                reqwest::Proxy::all(&proxy_url)
                    .map_err(|error| NetworkError::Invalid(error.to_string()))?,
            );
            ai = ai.proxy(
                reqwest::Proxy::all(proxy_url)
                    .map_err(|error| NetworkError::Invalid(error.to_string()))?,
            );
        }
        let canonical = canonical
            .build()
            .map_err(|error| NetworkError::Invalid(error.to_string()))?;
        let ai = ai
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
