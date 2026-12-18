use crate::db::models::{DownloadTaskView, NewDownloadTask};
use crate::db::repository::{Repository, RepositoryError};
use crate::network::NetworkClients;
use futures_util::StreamExt;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::fs::{self, OpenOptions};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tempfile::Builder;
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};
use url::Url;
use uuid::Uuid;

static DOWNLOAD_RESERVATION_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DownloadResult {
    pub path: String,
    pub bytes_written: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DownloadSourceKind {
    Original,
    Mirror,
}

impl DownloadSourceKind {
    fn as_str(self) -> &'static str {
        match self {
            Self::Original => "original",
            Self::Mirror => "mirror",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DownloadRoute {
    Canonical,
    NoProxy,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedDownload {
    pub asset_id: String,
    pub project_name: String,
    pub release_tag: String,
    pub file_name: String,
    pub source_id: String,
    pub source_kind: DownloadSourceKind,
    pub source_name: Option<String>,
    pub resolved_url: Url,
    pub route: DownloadRoute,
    pub sha256: Option<[u8; 32]>,
}

#[derive(Debug, thiserror::Error)]
pub enum DownloadError {
    #[error("asset not found")]
    AssetNotFound,
    #[error("download mirror not found")]
    MirrorNotFound,
    #[error("download source is not valid for this project")]
    InvalidSource,
    #[error("invalid download URL")]
    InvalidUrl,
    #[error("destination already exists")]
    DestinationExists,
    #[error("invalid download directory: {0}")]
    InvalidDownloadDirectory(String),
    #[error("unsupported or malformed asset digest")]
    InvalidDigest,
    #[error("downloaded file does not match the published SHA-256 digest")]
    DigestMismatch,
    #[error("download failed: {0}")]
    DownloadFailed(String),
}

impl DownloadError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::AssetNotFound => "asset_not_found",
            Self::MirrorNotFound => "mirror_not_found",
            Self::InvalidSource => "invalid_download_source",
            Self::InvalidUrl => "invalid_download_url",
            Self::DestinationExists => "destination_exists",
            Self::InvalidDownloadDirectory(_) => "invalid_download_directory",
            Self::InvalidDigest => "invalid_digest",
            Self::DigestMismatch => "digest_mismatch",
            Self::DownloadFailed(_) => "download_failed",
        }
    }
}

pub async fn resolve_download(
    repo: &Repository,
    asset_id: &str,
    source_id: &str,
) -> Result<ResolvedDownload, DownloadError> {
    let asset = repo
        .load_asset_download_snapshot(asset_id)
        .await
        .map_err(map_asset_error)?;
    let (source_kind, source_name, url, route) = if source_id == "original" {
        (
            DownloadSourceKind::Original,
            None,
            asset.original_url.clone(),
            DownloadRoute::Canonical,
        )
    } else {
        if asset.source != crate::providers::SourceKind::Github {
            return Err(DownloadError::InvalidSource);
        }
        let mirror = repo
            .load_download_mirror(source_id)
            .await
            .map_err(map_mirror_error)?;
        (
            DownloadSourceKind::Mirror,
            Some(mirror.name),
            mirror.url_template.replace("{url}", &asset.original_url),
            DownloadRoute::NoProxy,
        )
    };
    let resolved_url = parse_download_url(&url)?;

    Ok(ResolvedDownload {
        asset_id: asset.asset_id,
        project_name: asset.project_name,
        release_tag: asset.release_tag,
        file_name: asset.file_name,
        source_id: source_id.to_owned(),
        source_kind,
        source_name,
        resolved_url,
        route,
        sha256: asset.digest.as_deref().map(parse_sha256).transpose()?,
    })
}

pub async fn create_download_task(
    repo: &Repository,
    asset_id: &str,
    source_id: &str,
) -> Result<DownloadTaskView, DownloadError> {
    let directory = repo
        .load_download_directory()
        .await
        .map_err(download_repository)?;
    let directory = validate_download_directory(directory.as_deref())?;
    let (task, _) = create_download_task_in_directory(repo, asset_id, source_id, &directory).await?;
    Ok(task)
}

pub(crate) async fn create_download_task_in_directory(
    repo: &Repository,
    asset_id: &str,
    source_id: &str,
    directory: &Path,
) -> Result<(DownloadTaskView, Option<[u8; 32]>), DownloadError> {
    let resolved = resolve_download(repo, asset_id, source_id).await?;
    let directory = validate_download_directory_path(directory)?;
    let task_id = Uuid::new_v4().to_string();
    let safe_name = sanitize_file_name(&resolved.file_name);
    let (file_name, destination_path, temporary_path) =
        reserve_download_paths(&directory, &safe_name, &task_id)?;
    let task = NewDownloadTask {
        asset_id: resolved.asset_id,
        project_name: resolved.project_name,
        release_tag: resolved.release_tag,
        file_name,
        source_id: resolved.source_id,
        source_kind: resolved.source_kind.as_str().into(),
        source_name: resolved.source_name,
        resolved_url: resolved.resolved_url.into(),
        destination_path: path_string(&destination_path),
        temporary_path: path_string(&temporary_path),
        total_bytes: None,
    };
    match repo.insert_download_task_with_id(&task_id, &task).await {
        Ok(task) => Ok((task, resolved.sha256)),
        Err(error) => {
            let _ = fs::remove_file(&temporary_path);
            Err(download_repository(error))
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
    let resolved = resolve_download(repo, asset_id, source_id).await?;
    let client = match resolved.route {
        DownloadRoute::Canonical => clients.canonical.clone(),
        DownloadRoute::NoProxy => clients.no_proxy.clone(),
    };
    let parsed = resolved.resolved_url;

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

    let response = client
        .get(parsed)
        .header(reqwest::header::ACCEPT_ENCODING, "identity")
        .send()
        .await
        .map_err(download_reqwest)?
        .error_for_status()
        .map_err(download_reqwest)?;
    if response.status() != reqwest::StatusCode::OK
        || response.headers().contains_key(reqwest::header::CONTENT_RANGE)
    {
        return Err(DownloadError::DownloadFailed("expected a full response".into()));
    }
    let mut stream = response.bytes_stream();
    let mut bytes_written = 0u64;
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(download_reqwest)?;
        file.write_all(&chunk).await.map_err(download_io)?;
        bytes_written += chunk.len() as u64;
    }
    file.flush().await.map_err(download_io)?;
    if let Some(expected) = &resolved.sha256 {
        if !verify_sha256(&mut file, expected).await.map_err(download_io)? {
            return Err(DownloadError::DigestMismatch);
        }
    }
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

fn parse_sha256(value: &str) -> Result<[u8; 32], DownloadError> {
    let (algorithm, hex) = value.split_once(':').ok_or(DownloadError::InvalidDigest)?;
    if !algorithm.eq_ignore_ascii_case("sha256") || hex.len() != 64 || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(DownloadError::InvalidDigest);
    }
    let mut digest = [0; 32];
    for (index, byte) in digest.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&hex[index * 2..index * 2 + 2], 16)
            .map_err(|_| DownloadError::InvalidDigest)?;
    }
    Ok(digest)
}

// Read the flushed part, including any prefix retained across pauses, before publishing it.
pub(crate) async fn verify_sha256(
    file: &mut tokio::fs::File,
    expected: &[u8; 32],
) -> io::Result<bool> {
    file.rewind().await?;
    let mut hash = Sha256::new();
    let mut buffer = vec![0; 64 * 1024];
    loop {
        let count = file.read(&mut buffer).await?;
        if count == 0 {
            break;
        }
        hash.update(&buffer[..count]);
    }
    let actual: [u8; 32] = hash.finalize().into();
    Ok(&actual == expected)
}

fn parse_download_url(value: &str) -> Result<Url, DownloadError> {
    let parsed = Url::parse(value).map_err(|_| DownloadError::InvalidUrl)?;
    if matches!(parsed.scheme(), "http" | "https") {
        Ok(parsed)
    } else {
        Err(DownloadError::InvalidUrl)
    }
}

fn validate_download_directory(value: Option<&str>) -> Result<PathBuf, DownloadError> {
    let value = value
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| DownloadError::InvalidDownloadDirectory("not configured".into()))?;
    validate_download_directory_path(Path::new(value))
}

fn validate_download_directory_path(path: &Path) -> Result<PathBuf, DownloadError> {
    let metadata = fs::metadata(path).map_err(invalid_download_directory)?;
    if !metadata.is_dir() {
        return Err(DownloadError::InvalidDownloadDirectory(format!(
            "not a directory: {}",
            path.display()
        )));
    }
    fs::canonicalize(path).map_err(invalid_download_directory)
}

fn sanitize_file_name(value: &str) -> String {
    let normalized = value.replace('\\', "/");
    let base = Path::new(&normalized)
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("download");
    let mut safe = base
        .chars()
        .map(|character| {
            if character.is_control() || matches!(character, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') {
                '_'
            } else {
                character
            }
        })
        .collect::<String>();
    while safe.contains("..") {
        safe = safe.replace("..", "_");
    }
    safe = safe.trim_matches(['.', ' ']).to_owned();
    if safe.is_empty() {
        "download".into()
    } else {
        safe
    }
}

fn reserve_download_paths(
    directory: &Path,
    file_name: &str,
    task_id: &str,
) -> Result<(String, PathBuf, PathBuf), DownloadError> {
    let _reservation = DOWNLOAD_RESERVATION_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    for index in 0_u64.. {
        let candidate = indexed_file_name(file_name, index);
        let destination = directory.join(&candidate);
        if path_entry_exists(&destination)? || has_part_reservation(directory, &candidate)? {
            continue;
        }
        let temporary = directory.join(format!(".{candidate}.{task_id}.octopus-part"));
        match OpenOptions::new().write(true).create_new(true).open(&temporary) {
            Ok(file) => {
                drop(file);
                return Ok((candidate, destination, temporary));
            }
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(invalid_download_directory(error)),
        }
    }
    unreachable!("download name index is unbounded")
}

fn indexed_file_name(file_name: &str, index: u64) -> String {
    if index == 0 {
        return file_name.to_owned();
    }
    let path = Path::new(file_name);
    let stem = path.file_stem().and_then(|value| value.to_str()).unwrap_or("download");
    match path.extension().and_then(|value| value.to_str()) {
        Some(extension) if !extension.is_empty() => format!("{stem} ({index}).{extension}"),
        _ => format!("{stem} ({index})"),
    }
}

fn has_part_reservation(directory: &Path, file_name: &str) -> Result<bool, DownloadError> {
    for entry in fs::read_dir(directory).map_err(invalid_download_directory)? {
        let entry = entry.map_err(invalid_download_directory)?;
        let reserved = entry
            .file_name()
            .to_str()
            .is_some_and(|name| part_file_reserves(name, file_name));
        if reserved {
            return Ok(true);
        }
    }
    Ok(false)
}

fn part_file_reserves(entry_name: &str, file_name: &str) -> bool {
    let Some(inner) = entry_name
        .strip_prefix('.')
        .and_then(|name| name.strip_suffix(".octopus-part"))
    else {
        return false;
    };
    let Some((reserved_name, task_id)) = inner.rsplit_once('.') else {
        return false;
    };
    reserved_name == file_name && Uuid::parse_str(task_id).is_ok()
}

fn path_entry_exists(path: &Path) -> Result<bool, DownloadError> {
    match fs::symlink_metadata(path) {
        Ok(_) => Ok(true),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(invalid_download_directory(error)),
    }
}

fn invalid_download_directory(error: io::Error) -> DownloadError {
    DownloadError::InvalidDownloadDirectory(error.to_string())
}

fn download_repository(error: RepositoryError) -> DownloadError {
    DownloadError::DownloadFailed(error.to_string())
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
