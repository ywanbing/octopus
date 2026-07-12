use super::normalizer::{normalize_gitee_release, normalize_tag, GiteeReleaseRaw, TagRaw};
use super::{FetchResult, ProviderError, ReleaseProvider, SourceKind};
use async_trait::async_trait;

pub struct GiteeProvider { client: reqwest::Client, base_url: String }
impl GiteeProvider { pub fn new(client: reqwest::Client, base_url: impl Into<String>) -> Self { Self { client, base_url: base_url.into() } } }

#[async_trait]
impl ReleaseProvider for GiteeProvider {
    async fn fetch_releases(&self, owner: &str, repo: &str) -> Result<FetchResult, ProviderError> {
        let url = format!("{}/repos/{}/{}/releases?per_page=100&direction=desc", self.base_url, owner, repo);
        let response = self.client.get(&url).send().await.map_err(|e| ProviderError::Transient { message: e.to_string(), retry_after_seconds: None })?;
        let status = response.status().as_u16();
        let etag = header(&response, "etag");
        let last_modified = header(&response, "last-modified");
        classify_status(status)?;
        let raw: Vec<GiteeReleaseRaw> = response.json().await.map_err(|e| ProviderError::Normalization(e.to_string()))?;
        let mut releases = raw.into_iter().map(normalize_gitee_release).collect::<Result<Vec<_>, _>>()?;
        if releases.is_empty() { releases = self.fetch_tags(owner, repo).await?; }
        Ok(FetchResult { releases, etag, last_modified, http_status: status })
    }
}
impl GiteeProvider {
    async fn fetch_tags(&self, owner: &str, repo: &str) -> Result<Vec<super::CanonicalRelease>, ProviderError> {
        let url = format!("{}/repos/{}/{}/tags?per_page=100&direction=desc", self.base_url, owner, repo);
        let response = self.client.get(&url).send().await.map_err(|e| ProviderError::Transient { message: e.to_string(), retry_after_seconds: None })?;
        let status = response.status().as_u16();
        classify_status(status)?;
        let tags: Vec<TagRaw> = response.json().await.map_err(|e| ProviderError::Normalization(e.to_string()))?;
        Ok(tags.into_iter().map(|t| normalize_tag(SourceKind::Gitee, t.name)).collect())
    }
}
fn header(response: &reqwest::Response, name: &str) -> Option<String> { response.headers().get(name).and_then(|v| v.to_str().ok()).map(ToOwned::to_owned) }
fn classify_status(status: u16) -> Result<(), ProviderError> {
    match status { 200..=299 => Ok(()), 404 => Err(ProviderError::NotFound), 401 | 403 => Err(ProviderError::Forbidden { message: "forbidden".into() }), 429 | 500..=599 => Err(ProviderError::Transient { message: format!("http {status}"), retry_after_seconds: Some(60) }), _ => Err(ProviderError::Http { status, message: "unexpected status".into() }) }
}
