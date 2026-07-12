use super::normalizer::{normalize_github_release, normalize_tag, GitHubReleaseRaw, TagRaw};
use super::{FetchResult, ProviderError, ReleaseProvider, SourceKind};
use async_trait::async_trait;

pub struct GitHubProvider { client: reqwest::Client, base_url: String }
impl GitHubProvider { pub fn new(client: reqwest::Client, base_url: impl Into<String>) -> Self { Self { client, base_url: base_url.into() } } }

#[async_trait]
impl ReleaseProvider for GitHubProvider {
    async fn fetch_releases(&self, owner: &str, repo: &str) -> Result<FetchResult, ProviderError> {
        let url = format!("{}/repos/{}/{}/releases?per_page=100", self.base_url, owner, repo);
        let response = self.client.get(&url)
            .header("Accept", "application/vnd.github+json")
            .header("X-GitHub-Api-Version", "2022-11-28")
            .header("User-Agent", "octopus-release-tracker")
            .send().await.map_err(|e| ProviderError::Transient { message: e.to_string(), retry_after_seconds: None })?;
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
    async fn fetch_tags(&self, owner: &str, repo: &str) -> Result<Vec<super::CanonicalRelease>, ProviderError> {
        let url = format!("{}/repos/{}/{}/tags?per_page=100", self.base_url, owner, repo);
        let response = self.client.get(&url).header("User-Agent", "octopus-release-tracker").send().await.map_err(|e| ProviderError::Transient { message: e.to_string(), retry_after_seconds: None })?;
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
