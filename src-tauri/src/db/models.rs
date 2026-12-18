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
pub struct ReleaseAssetView { pub id: String, pub name: String, pub download_url: String, pub content_type: Option<String>, pub size_bytes: Option<i64>, pub download_count: Option<i64>, pub download_sources: Vec<DownloadSourceView> }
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
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SyncStateRecord {
    pub id: String,
    pub entity_type: String,
    pub entity_id: String,
    pub source: String,
    pub status: String,
    pub etag: Option<String>,
    pub last_modified: Option<String>,
    pub last_http_status: Option<i64>,
    pub attempt_count: i64,
    pub last_success_at: Option<String>,
    pub last_failure_at: Option<String>,
    pub next_retry_at: Option<String>,
    pub error_kind: Option<String>,
    pub error_message: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}


#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DownloadStatus {
    Queued,
    Downloading,
    Paused,
    Completed,
    Failed,
    Canceled,
    Interrupted,
}

impl DownloadStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Queued => "queued",
            Self::Downloading => "downloading",
            Self::Paused => "paused",
            Self::Completed => "completed",
            Self::Failed => "failed",
            Self::Canceled => "canceled",
            Self::Interrupted => "interrupted",
        }
    }
}

impl TryFrom<&str> for DownloadStatus {
    type Error = String;

    fn try_from(value: &str) -> Result<Self, Self::Error> {
        match value {
            "queued" => Ok(Self::Queued),
            "downloading" => Ok(Self::Downloading),
            "paused" => Ok(Self::Paused),
            "completed" => Ok(Self::Completed),
            "failed" => Ok(Self::Failed),
            "canceled" => Ok(Self::Canceled),
            "interrupted" => Ok(Self::Interrupted),
            other => Err(format!("unsupported download status: {other}")),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DownloadFailure {
    pub code: String,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewDownloadTask {
    pub asset_id: String,
    pub project_name: String,
    pub release_tag: String,
    pub file_name: String,
    pub source_id: String,
    pub source_kind: String,
    pub source_name: Option<String>,
    pub resolved_url: String,
    pub destination_path: String,
    pub temporary_path: String,
    pub total_bytes: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DownloadTaskRecord {
    pub id: String,
    pub asset_id: String,
    pub project_name: String,
    pub release_tag: String,
    pub file_name: String,
    pub source_id: String,
    pub source_kind: String,
    pub source_name: Option<String>,
    pub resolved_url: String,
    pub destination_path: String,
    pub temporary_path: String,
    pub status: DownloadStatus,
    pub bytes_written: u64,
    pub total_bytes: Option<u64>,
    pub error_code: Option<String>,
    pub error_message: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub completed_at: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadTaskView {
    pub id: String,
    pub asset_id: String,
    pub project_name: String,
    pub release_tag: String,
    pub file_name: String,
    pub source_id: String,
    pub source_kind: String,
    pub source_name: Option<String>,
    pub resolved_url: String,
    pub destination_path: String,
    pub temporary_path: String,
    pub status: DownloadStatus,
    pub bytes_written: u64,
    pub total_bytes: Option<u64>,
    pub error_code: Option<String>,
    pub error_message: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub completed_at: Option<String>,
}

impl From<DownloadTaskRecord> for DownloadTaskView {
    fn from(record: DownloadTaskRecord) -> Self {
        Self {
            id: record.id,
            asset_id: record.asset_id,
            project_name: record.project_name,
            release_tag: record.release_tag,
            file_name: record.file_name,
            source_id: record.source_id,
            source_kind: record.source_kind,
            source_name: record.source_name,
            resolved_url: record.resolved_url,
            destination_path: record.destination_path,
            temporary_path: record.temporary_path,
            status: record.status,
            bytes_written: record.bytes_written,
            total_bytes: record.total_bytes,
            error_code: record.error_code,
            error_message: record.error_message,
            created_at: record.created_at,
            updated_at: record.updated_at,
            completed_at: record.completed_at,
        }
    }
}
