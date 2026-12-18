use super::normalizer::{normalize_github_release, normalize_tag, GitHubReleaseRaw, TagRaw};
use super::{FetchResult, ProviderError, ReleaseProvider, SourceKind};
use async_trait::async_trait;
use crate::settings::credentials::{CredentialKey, CredentialStore, KeyringCredentialStore};
use reqwest::{Client, RequestBuilder, Url};
use std::time::Duration;

pub(crate) const API_BASE: &str = "https://api.github.com";

pub(crate) fn is_api_url(url: &Url) -> bool {
    url.scheme() == "https" && url.host_str() == Some("api.github.com") && url.port().is_none()
        && url.username().is_empty() && url.password().is_none()
}

pub(crate) async fn api_request(client: &Client, url: Url, store: &dyn CredentialStore) -> RequestBuilder {
    let authenticated_origin = is_api_url(&url);
    let request = client.get(url)
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .header("User-Agent", "octopus-release-tracker")
        .timeout(Duration::from_secs(30));
    // Keyring access is optional; public repositories must work without it.
    if authenticated_origin {
        if let Ok(Ok(Some(token))) = tokio::time::timeout(
            Duration::from_secs(3), store.get(&CredentialKey::GithubToken),
        ).await {
            return request.bearer_auth(token);
        }
    }
    request
}

pub struct GitHubProvider { client: reqwest::Client, base_url: String }
impl GitHubProvider { pub fn new(client: reqwest::Client, base_url: impl Into<String>) -> Self { Self { client, base_url: base_url.into() } } }

#[async_trait]
impl ReleaseProvider for GitHubProvider {
    async fn fetch_releases(&self, owner: &str, repo: &str) -> Result<FetchResult, ProviderError> {
        let response = self.fetch(owner, repo, "releases").await?;
        let status = response.status().as_u16();
        let etag = header(&response, "etag");
        let last_modified = header(&response, "last-modified");
        if status == 304 { return Ok(FetchResult { releases: vec![], etag, last_modified, http_status: status }); }
        classify_status(status, &response)?;
        let raw: Vec<GitHubReleaseRaw> = response.json().await.map_err(|e| ProviderError::Normalization(e.to_string()))?;
        let mut releases = raw.into_iter().filter(|r| !r.draft).map(normalize_github_release).collect::<Result<Vec<_>, _>>()?;
        if releases.is_empty() {
            releases = self.fetch_tags(owner, repo).await?;
        }
        Ok(FetchResult { releases, etag, last_modified, http_status: status })
    }
}

impl GitHubProvider {
    async fn fetch(&self, owner: &str, repo: &str, resource: &str) -> Result<reqwest::Response, ProviderError> {
        let mut url = Url::parse(&self.base_url).map_err(|_| ProviderError::NotFound)?;
        if [owner, repo].iter().any(|value| matches!(*value, "" | "." | "..")) {
            return Err(ProviderError::NotFound);
        }
        url.path_segments_mut().map_err(|_| ProviderError::NotFound)?
            .pop_if_empty().extend(["repos", owner, repo, resource]);
        url.set_query(Some("per_page=100"));
        api_request(&self.client, url, &KeyringCredentialStore::new()).await
            .send().await.map_err(|_| ProviderError::Transient {
                message: "GitHub request failed".into(), retry_after_seconds: None,
            })
    }

    async fn fetch_tags(&self, owner: &str, repo: &str) -> Result<Vec<super::CanonicalRelease>, ProviderError> {
        let response = self.fetch(owner, repo, "tags").await?;
        let status = response.status().as_u16();
        classify_status(status, &response)?;
        let tags: Vec<TagRaw> = response.json().await.map_err(|e| ProviderError::Normalization(e.to_string()))?;
        Ok(tags.into_iter().map(|t| normalize_tag(SourceKind::Github, t.name)).collect())
    }
}

fn header(response: &reqwest::Response, name: &str) -> Option<String> { response.headers().get(name).and_then(|v| v.to_str().ok()).map(ToOwned::to_owned) }
fn classify_status(status: u16, response: &reqwest::Response) -> Result<(), ProviderError> {
    match status {
        200..=299 => Ok(()),
        404 => Err(ProviderError::NotFound),
        401 | 403 => Err(ProviderError::Forbidden { message: "forbidden".into() }),
        429 | 500..=599 => Err(ProviderError::Transient { message: format!("http {status}"), retry_after_seconds: header(response, "retry-after").and_then(|v| v.parse().ok()).or(Some(60)) }),
        _ => Err(ProviderError::Http { status, message: "unexpected status".into() }),
    }
}
