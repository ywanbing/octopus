use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use std::fmt;
use std::sync::Arc;

pub mod gitee;
pub mod github;
pub mod normalizer;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SourceKind {
    Github,
    Gitee,
}

impl SourceKind {
    pub fn as_str(self) -> &'static str {
        match self {
            SourceKind::Github => "github",
            SourceKind::Gitee => "gitee",
        }
    }

    pub fn repo_url(self, owner: &str, repo: &str) -> String {
        match self {
            SourceKind::Github => format!("https://github.com/{owner}/{repo}"),
            SourceKind::Gitee => format!("https://gitee.com/{owner}/{repo}"),
        }
    }
}

impl TryFrom<&str> for SourceKind {
    type Error = String;
    fn try_from(value: &str) -> Result<Self, Self::Error> {
        match value {
            "github" => Ok(SourceKind::Github),
            "gitee" => Ok(SourceKind::Gitee),
            other => Err(format!("unsupported source: {other}")),
        }
    }
}

impl fmt::Display for SourceKind {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result { f.write_str(self.as_str()) }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CanonicalAsset {
    pub external_id: String,
    pub name: String,
    pub download_url: String,
    pub content_type: Option<String>,
    pub size_bytes: Option<i64>,
    pub download_count: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CanonicalRelease {
    pub source: SourceKind,
    pub external_id: String,
    pub tag_name: String,
    pub title: Option<String>,
    pub original_body: String,
    pub published_at: Option<String>,
    pub source_url: Option<String>,
    pub author_name: Option<String>,
    pub is_draft: bool,
    pub is_prerelease: bool,
    pub metadata_json: String,
    pub assets: Vec<CanonicalAsset>,
}

#[derive(Debug, Clone)]
pub struct FetchResult {
    pub releases: Vec<CanonicalRelease>,
    pub etag: Option<String>,
    pub last_modified: Option<String>,
    pub http_status: u16,
}

#[derive(Debug, thiserror::Error)]
pub enum ProviderError {
    #[error("not found")]
    NotFound,
    #[error("forbidden: {message}")]
    Forbidden { message: String },
    #[error("transient: {message}")]
    Transient { message: String, retry_after_seconds: Option<i64> },
    #[error("http {status}: {message}")]
    Http { status: u16, message: String },
    #[error("normalization: {0}")]
    Normalization(String),
}

#[async_trait]
pub trait ReleaseProvider: Send + Sync {
    async fn fetch_releases(&self, owner: &str, repo: &str) -> Result<FetchResult, ProviderError>;
}

#[derive(Clone)]
pub struct ProviderRegistry {
    github: Arc<dyn ReleaseProvider>,
    gitee: Arc<dyn ReleaseProvider>,
}

impl ProviderRegistry {
    pub fn new() -> Self { Self::with_client(reqwest::Client::new()) }

    pub fn with_client(client: reqwest::Client) -> Self {
        Self {
            github: Arc::new(github::GitHubProvider::new(client.clone(), "https://api.github.com")),
            gitee: Arc::new(gitee::GiteeProvider::new(client, "https://gitee.com/api/v5")),
        }
    }

    pub fn for_tests(github: Arc<dyn ReleaseProvider>, gitee: Arc<dyn ReleaseProvider>) -> Self { Self { github, gitee } }

    pub fn provider(&self, source: SourceKind) -> Arc<dyn ReleaseProvider> {
        match source { SourceKind::Github => self.github.clone(), SourceKind::Gitee => self.gitee.clone() }
    }
}

impl Default for ProviderRegistry { fn default() -> Self { Self::new() } }
