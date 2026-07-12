use crate::settings::{validate_proxy_url, MirrorSetting, SettingsRecord};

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
    pub no_proxy: reqwest::Client,
    pub mirrors: Vec<MirrorClient>,
}

impl NetworkClients {
    pub fn build(settings: &SettingsRecord) -> Result<Self, NetworkError> {
        let mut canonical = reqwest::Client::builder().no_proxy();
        if let Some(proxy_url) = validate_proxy_url(settings.proxy_url.as_deref()).map_err(NetworkError::Invalid)? {
            canonical = canonical.proxy(reqwest::Proxy::all(proxy_url).map_err(|error| NetworkError::Invalid(error.to_string()))?);
        }
        let canonical = canonical.build().map_err(|error| NetworkError::Invalid(error.to_string()))?;
        let no_proxy = reqwest::Client::builder().no_proxy().build().map_err(|error| NetworkError::Invalid(error.to_string()))?;
        let mirrors = settings.mirrors.iter().cloned().map(|mirror| MirrorClient { mirror, client: no_proxy.clone() }).collect();
        Ok(Self { canonical, no_proxy, mirrors })
    }
}
