use crate::db::repository::{Repository, RepositoryError};
use crate::network::NetworkClients;
use futures_util::StreamExt;
use serde::Serialize;
use std::io;
use std::path::{Path, PathBuf};
use tempfile::Builder;
use tokio::io::AsyncWriteExt;
use url::Url;

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DownloadResult {
    pub path: String,
    pub bytes_written: u64,
}

#[derive(Debug, thiserror::Error)]
pub enum DownloadError {
    #[error("asset not found")]
    AssetNotFound,
    #[error("download mirror not found")]
    MirrorNotFound,
    #[error("invalid download URL")]
    InvalidUrl,
    #[error("destination already exists")]
    DestinationExists,
    #[error("download failed: {0}")]
    DownloadFailed(String),
}

impl DownloadError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::AssetNotFound => "asset_not_found",
            Self::MirrorNotFound => "mirror_not_found",
            Self::InvalidUrl => "invalid_download_url",
            Self::DestinationExists => "destination_exists",
            Self::DownloadFailed(_) => "download_failed",
        }
    }
}

pub async fn download_asset(
    repo: &Repository,
    clients: &NetworkClients,
    asset_id: &str,
    source_id: &str,
    destination: impl AsRef<Path>,
) -> Result<DownloadResult, DownloadError> {
    let asset = repo.load_asset_download(asset_id).await.map_err(map_asset_error)?;
    let (url, client) = if source_id == "original" {
        (asset.url, clients.canonical.clone())
    } else {
        let mirror = repo.load_mirror_download(source_id).await.map_err(map_mirror_error)?;
        (mirror.url_template.replace("{url}", &asset.url), clients.no_proxy.clone())
    };
    let parsed = Url::parse(&url).map_err(|_| DownloadError::InvalidUrl)?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(DownloadError::InvalidUrl);
    }

    let destination = destination.as_ref();
    if destination.exists() {
        return Err(DownloadError::DestinationExists);
    }
    let directory = destination.parent().ok_or_else(|| DownloadError::DownloadFailed("destination has no parent directory".into()))?;
    let filename = destination.file_name().and_then(|name| name.to_str()).ok_or_else(|| DownloadError::DownloadFailed("destination has no file name".into()))?;
    let prefix = format!(".{filename}.");
    let named = Builder::new().prefix(&prefix).suffix(".octopus-part").tempfile_in(directory).map_err(download_io)?;
    let (file, temp_path) = named.into_parts();
    let mut file = tokio::fs::File::from_std(file);

    let response = client.get(parsed).send().await.map_err(download_reqwest)?;
    let response = response.error_for_status().map_err(download_reqwest)?;
    let mut stream = response.bytes_stream();
    let mut bytes_written = 0u64;
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(download_reqwest)?;
        file.write_all(&chunk).await.map_err(download_io)?;
        bytes_written += chunk.len() as u64;
    }
    file.flush().await.map_err(download_io)?;
    drop(file);

    temp_path.persist_noclobber(destination).map_err(|error| {
        if error.error.kind() == io::ErrorKind::AlreadyExists {
            DownloadError::DestinationExists
        } else {
            download_io(error.error)
        }
    })?;
    Ok(DownloadResult { path: path_string(destination), bytes_written })
}

fn map_asset_error(error: RepositoryError) -> DownloadError {
    match error { RepositoryError::NotFound => DownloadError::AssetNotFound, other => DownloadError::DownloadFailed(other.to_string()) }
}
fn map_mirror_error(error: RepositoryError) -> DownloadError {
    match error { RepositoryError::NotFound => DownloadError::MirrorNotFound, other => DownloadError::DownloadFailed(other.to_string()) }
}
fn download_reqwest(error: reqwest::Error) -> DownloadError { DownloadError::DownloadFailed(error.to_string()) }
fn download_io(error: io::Error) -> DownloadError { DownloadError::DownloadFailed(error.to_string()) }
fn path_string(path: &Path) -> String { PathBuf::from(path).to_string_lossy().into_owned() }
