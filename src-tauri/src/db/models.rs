use crate::providers::SourceKind;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupView { pub id: String, pub name: String, pub sort_order: i64, pub projects: Vec<ProjectView> }
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectView { pub id: String, pub group_id: String, pub source: SourceKind, pub owner: String, pub repo: String, pub display_name: String, pub repo_url: String, pub sync_status: String, pub sync_message: Option<String>, pub last_success_at: Option<String>, pub latest_release_id: Option<String> }
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DownloadSourceView { pub id: String, pub kind: String, pub name: Option<String> }
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseAssetView { pub id: String, pub name: String, pub content_type: Option<String>, pub size_bytes: Option<i64>, pub download_count: Option<i64>, pub download_sources: Vec<DownloadSourceView> }
#[derive(Debug, Clone)]
pub struct AssetDownloadRecord { pub url: String }
#[derive(Debug, Clone)]
pub struct MirrorDownloadRecord { pub url_template: String }
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranslationView { pub language: String, pub provider_id: String, pub status: String, pub blocked_reason: Option<String>, pub translated_body: Option<String> }
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseView { pub id: String, pub project_id: String, pub tag_name: String, pub title: Option<String>, pub original_body: String, pub published_at: Option<String>, pub source_url: Option<String>, pub author_name: Option<String>, pub is_prerelease: bool, pub assets: Vec<ReleaseAssetView>, pub translation: TranslationView }
#[derive(Debug, Clone)]
pub struct TranslationJob {
    pub release_id: String,
    pub title: Option<String>,
    pub body: String,
    pub source_hash: String,
    pub translation_source_hash: String,
    pub provider_id: String,
    pub status: String,
    pub translated_body: Option<String>,
}
#[derive(Debug, Clone)]
pub struct ProjectRecord { pub id: String, pub group_id: String, pub source: SourceKind, pub owner: String, pub repo: String, pub display_name: String, pub repo_url: String, pub latest_release_id: Option<String> }
#[derive(Debug, Clone)]
pub struct SyncStateRecord { pub status: String, pub attempt_count: i64, pub last_success_at: Option<String>, pub next_retry_at: Option<String> }
