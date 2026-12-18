use crate::db::models::{DownloadFailure, DownloadStatus, DownloadTaskRecord, DownloadTaskView};
use crate::db::repository::{Repository, RepositoryError};
use crate::downloads::{create_download_task_in_directory, verify_sha256, DownloadError};
use crate::network::NetworkClients;
use async_trait::async_trait;
use futures_util::StreamExt;
use reqwest::header::{HeaderValue, ACCEPT_ENCODING, CONTENT_RANGE, ETAG, IF_RANGE, RANGE};
use reqwest::StatusCode;
use std::collections::{HashMap, HashSet};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::io::AsyncWriteExt;
use tokio::sync::{oneshot, watch, Mutex, RwLock};
use tokio::task::JoinHandle;

const PROGRESS_INTERVAL: Duration = Duration::from_millis(200);
const CLEANUP_MARKER_SUFFIX: &str = ".octopus-cleanup";
const CLEANUP_LINKED_MARKER_SUFFIX: &str = ".octopus-cleanup-linked";
const CLEANUP_QUARANTINED_MARKER_SUFFIX: &str = ".octopus-cleanup-quarantined";
const CLEANUP_MOVED_MARKER_SUFFIX: &str = ".octopus-cleanup-moved";
const CLEANUP_MOVED_QUARANTINED_MARKER_SUFFIX: &str = ".octopus-cleanup-moved-quarantined";
const CLEANUP_ROLLBACK_MARKER_SUFFIX: &str = ".octopus-cleanup-rollback";
const CLEANUP_COMPLETED_MARKER_SUFFIX: &str = ".octopus-cleanup-completed";
const CLEANUP_QUARANTINE_SUFFIX: &str = ".octopus-cleanup-quarantine";

pub trait DownloadNotifier: Send + Sync {
    fn notify(&self, task: DownloadTaskView);
}

#[async_trait]
pub trait DownloadFileOps: Send + Sync {
    async fn remove_file(&self, path: &Path) -> io::Result<()>;
    async fn rename_noclobber(&self, from: &Path, to: &Path) -> io::Result<()>;
    async fn hard_link(&self, from: &Path, to: &Path) -> io::Result<()>;
}

struct SystemDownloadFileOps;

#[async_trait]
impl DownloadFileOps for SystemDownloadFileOps {
    async fn remove_file(&self, path: &Path) -> io::Result<()> {
        tokio::fs::remove_file(path).await
    }
    async fn rename_noclobber(&self, from: &Path, to: &Path) -> io::Result<()> {
        rename_noclobber(from, to).await
    }

    async fn hard_link(&self, from: &Path, to: &Path) -> io::Result<()> {
        tokio::fs::hard_link(from, to).await
    }
}

pub trait Clock: Send + Sync {
    fn now(&self) -> Duration;
}

pub struct SystemClock {
    started_at: Instant,
}

impl SystemClock {
    pub fn new() -> Self {
        Self {
            started_at: Instant::now(),
        }
    }
}

impl Default for SystemClock {
    fn default() -> Self {
        Self::new()
    }
}

impl Clock for SystemClock {
    fn now(&self) -> Duration {
        self.started_at.elapsed()
    }
}

#[derive(Debug, thiserror::Error)]
pub enum DownloadManagerError {
    #[error("download repository: {0}")]
    Repository(#[from] RepositoryError),
    #[error("download setup: {0}")]
    Setup(#[from] DownloadError),
    #[error("system download directory is unavailable")]
    DownloadDirectoryUnavailable,
    #[error("cannot {operation} download in state {status:?}")]
    InvalidState {
        operation: &'static str,
        status: DownloadStatus,
    },
    #[error("download cleanup must finish before retry")]
    CleanupRequired,
    #[error("download recovery cleanup failed: {0}")]
    RecoveryCleanup(#[source] io::Error),
    #[error("download worker is not available")]
    ControlUnavailable,
}

impl DownloadManagerError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::Repository(RepositoryError::NotFound) => "download_not_found",
            Self::Repository(_) => "download_repository_error",
            Self::Setup(error) => error.code(),
            Self::DownloadDirectoryUnavailable => "download_directory_unavailable",
            Self::InvalidState { .. } => "invalid_download_state",
            Self::CleanupRequired => "download_cleanup_required",
            Self::RecoveryCleanup(_) => "download_recovery_cleanup_failed",
            Self::ControlUnavailable => "download_control_unavailable",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum DownloadCommand {
    Run,
    Pause,
    Cancel,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum WorkerResult {
    Paused,
    Canceled,
    Completed,
}

#[derive(Debug, Clone, Copy)]
enum CleanupMarkerPhase {
    Prepared,
    Linked,
    Moved,
    Quarantined,
    MovedQuarantined,
    Rollback,
    Completed,
}

#[derive(Debug, Clone, Copy)]
struct ContentRange {
    start: u64,
    end: u64,
    total: u64,
}

// Lives only as long as this worker. A retry resolves a new asset snapshot.
struct TransferState {
    etag: Option<HeaderValue>,
    sha256: Option<[u8; 32]>,
}

struct DownloadControl {
    command_tx: watch::Sender<DownloadCommand>,
    join: JoinHandle<()>,
    action_lock: Arc<Mutex<()>>,
    accepting_commands: Arc<AtomicBool>,
}

pub struct DownloadManager {
    repo: Repository,
    network: Arc<RwLock<NetworkClients>>,
    system_download_directory: Option<PathBuf>,
    controls: Mutex<HashMap<String, DownloadControl>>,
    notifier: Arc<dyn DownloadNotifier>,
    clock: Arc<dyn Clock>,
    file_ops: Arc<dyn DownloadFileOps>,
}

impl DownloadManager {
    pub fn new(
        repo: Repository,
        network: Arc<RwLock<NetworkClients>>,
        notifier: Arc<dyn DownloadNotifier>,
        clock: Arc<dyn Clock>,
        system_download_directory: Option<PathBuf>,
    ) -> Arc<Self> {
        Self::new_with_file_ops(
            repo,
            network,
            notifier,
            clock,
            system_download_directory,
            Arc::new(SystemDownloadFileOps),
        )
    }
    pub fn new_with_file_ops(
        repo: Repository,
        network: Arc<RwLock<NetworkClients>>,
        notifier: Arc<dyn DownloadNotifier>,
        clock: Arc<dyn Clock>,
        system_download_directory: Option<PathBuf>,
        file_ops: Arc<dyn DownloadFileOps>,
    ) -> Arc<Self> {
        Arc::new(Self {
            repo,
            network,
            system_download_directory,
            controls: Mutex::new(HashMap::new()),
            notifier,
            clock,
            file_ops,
        })
    }

    pub async fn create(
        self: &Arc<Self>,
        asset_id: &str,
        source_id: &str,
    ) -> Result<DownloadTaskView, DownloadManagerError> {
        let configured = self.repo.load_download_directory().await?;
        let directory = configured
            .map(PathBuf::from)
            .or_else(|| self.system_download_directory.clone())
            .ok_or(DownloadManagerError::DownloadDirectoryUnavailable)?;
        let (task, sha256) =
            create_download_task_in_directory(&self.repo, asset_id, source_id, &directory).await?;
        self.notifier.notify(task.clone());
        self.start_worker(&task.id, TransferState { etag: None, sha256 }).await;
        Ok(task)
    }

    pub async fn retry(
        self: &Arc<Self>,
        task_id: &str,
    ) -> Result<DownloadTaskView, DownloadManagerError> {
        let previous = self
            .require_status(
                task_id,
                "retry",
                &[
                    DownloadStatus::Failed,
                    DownloadStatus::Canceled,
                    DownloadStatus::Interrupted,
                ],
            )
            .await?;
        ensure_cleanup_finished(&previous).await?;
        self.create(&previous.asset_id, &previous.source_id).await
    }

    pub async fn recover_interrupted(&self) -> Result<Vec<DownloadTaskView>, DownloadManagerError> {
        let newly_interrupted = self.repo.interrupt_active_downloads().await?;
        let new_ids = newly_interrupted
            .into_iter()
            .map(|record| record.id)
            .collect::<HashSet<_>>();
        let candidates = self.repo.list_download_tasks().await?;
        let mut interrupted = Vec::with_capacity(new_ids.len());
        let mut cleanup_error = None;
        for view in candidates {
            let marker = match find_cleanup_marker(Path::new(&view.temporary_path)).await {
                Ok(marker) => marker,
                Err(error) => {
                    if cleanup_error.is_none() {
                        cleanup_error = Some(error);
                    }
                    if view.status == DownloadStatus::Interrupted {
                        interrupted.push(view);
                    }
                    continue;
                }
            };
            if let Some((marker, phase)) = marker {
                let report_interrupted = view.status != DownloadStatus::Completed;
                if report_interrupted {
                    self.notifier.notify(view.clone());
                }
                if let Err(error) = self.recover_cleanup_obligation(&view, &marker, phase).await {
                    if cleanup_error.is_none() {
                        cleanup_error = Some(error);
                    }
                }
                if report_interrupted {
                    interrupted.push(view);
                }
                continue;
            }
            if view.status != DownloadStatus::Interrupted {
                continue;
            }
            let is_new = new_ids.contains(&view.id);
            if !is_new {
                match tokio::fs::try_exists(&view.temporary_path).await {
                    Ok(true) => {}
                    Ok(false) => continue,
                    Err(error) => {
                        if cleanup_error.is_none() {
                            cleanup_error = Some(error);
                        }
                    }
                }
            }
            self.notifier.notify(view.clone());
            if let Err(error) = self
                .file_ops
                .remove_file(Path::new(&view.temporary_path))
                .await
            {
                if error.kind() != io::ErrorKind::NotFound && cleanup_error.is_none() {
                    cleanup_error = Some(error);
                }
            }
            interrupted.push(view);
        }
        if let Some(error) = cleanup_error {
            Err(DownloadManagerError::RecoveryCleanup(error))
        } else {
            Ok(interrupted)
        }
    }

    async fn recover_cleanup_obligation(
        &self,
        task: &DownloadTaskView,
        marker: &Path,
        phase: CleanupMarkerPhase,
    ) -> io::Result<()> {
        match phase {
            CleanupMarkerPhase::Prepared => {
                let temporary = Path::new(&task.temporary_path);
                let marker_identity = tokio::fs::read_to_string(marker).await?;
                let temporary_exists = tokio::fs::try_exists(temporary).await?;
                if marker_identity.is_empty() {
                    if !temporary_exists {
                        return Err(cleanup_ownership_error(task));
                    }
                    let linked_marker = cleanup_linked_marker_path(temporary);
                    transition_cleanup_marker(marker, &linked_marker).await?;
                    return self.recover_linked_obligation(task, &linked_marker).await;
                }

                let destination = Path::new(&task.destination_path);
                let quarantine = cleanup_quarantine_path(temporary);
                let destination_exists = tokio::fs::try_exists(destination).await?;
                let quarantine_exists = tokio::fs::try_exists(&quarantine).await?;
                if temporary_exists {
                    if quarantine_exists {
                        return Err(quarantine_collision_error(task, &quarantine));
                    }
                    if task.status == DownloadStatus::Completed {
                        if destination_exists {
                            return Err(cleanup_ownership_error(task));
                        }
                        self.file_ops
                            .rename_noclobber(temporary, destination)
                            .await?;
                        let moved_marker = cleanup_moved_marker_path(temporary);
                        transition_cleanup_marker(marker, &moved_marker).await?;
                        return self.recover_moved_obligation(task, &moved_marker).await;
                    }
                    self.file_ops
                        .rename_noclobber(temporary, &quarantine)
                        .await?;
                    let quarantined_marker = cleanup_moved_quarantined_marker_path(temporary);
                    transition_cleanup_marker(marker, &quarantined_marker).await?;
                    return self
                        .recover_moved_quarantined_obligation(task, &quarantined_marker)
                        .await;
                }
                if quarantine_exists {
                    let quarantined_marker = cleanup_moved_quarantined_marker_path(temporary);
                    transition_cleanup_marker(marker, &quarantined_marker).await?;
                    return self
                        .recover_moved_quarantined_obligation(task, &quarantined_marker)
                        .await;
                }
                if !destination_exists
                    || !path_matches_identity(destination, &marker_identity).await?
                {
                    return Err(cleanup_ownership_error(task));
                }
                let moved_marker = cleanup_moved_marker_path(temporary);
                transition_cleanup_marker(marker, &moved_marker).await?;
                self.recover_moved_obligation(task, &moved_marker).await
            }
            CleanupMarkerPhase::Linked => self.recover_linked_obligation(task, marker).await,
            CleanupMarkerPhase::Moved => self.recover_moved_obligation(task, marker).await,
            CleanupMarkerPhase::Quarantined => {
                self.recover_quarantined_obligation(task, marker).await
            }
            CleanupMarkerPhase::MovedQuarantined => {
                self.recover_moved_quarantined_obligation(task, marker)
                    .await
            }
            CleanupMarkerPhase::Rollback => self.recover_rollback_obligation(task, marker).await,
            CleanupMarkerPhase::Completed => self.recover_completed_obligation(task, marker).await,
        }
    }

    async fn recover_linked_obligation(
        &self,
        task: &DownloadTaskView,
        marker: &Path,
    ) -> io::Result<()> {
        let temporary = Path::new(&task.temporary_path);
        if !tokio::fs::try_exists(temporary).await? {
            return Err(cleanup_ownership_error(task));
        }
        let destination = Path::new(&task.destination_path);
        if task.status == DownloadStatus::Completed {
            if !tokio::fs::try_exists(destination).await?
                || !files_share_identity(temporary, destination).await?
            {
                return Err(cleanup_ownership_error(task));
            }
            let completed_marker = cleanup_completed_marker_path(temporary);
            transition_cleanup_marker(marker, &completed_marker).await?;
            return self
                .recover_completed_obligation(task, &completed_marker)
                .await;
        }

        let quarantine = cleanup_quarantine_path(temporary);
        let destination_exists = tokio::fs::try_exists(destination).await?;
        let quarantine_exists = tokio::fs::try_exists(&quarantine).await?;
        if quarantine_exists {
            if destination_exists {
                return Err(quarantine_collision_error(task, &quarantine));
            }
            match files_share_identity(temporary, &quarantine).await {
                Ok(true) => {
                    let quarantined_marker = cleanup_quarantined_marker_path(temporary);
                    transition_cleanup_marker(marker, &quarantined_marker).await?;
                    return self
                        .recover_quarantined_obligation(task, &quarantined_marker)
                        .await;
                }
                Ok(false) => {
                    self.file_ops
                        .rename_noclobber(&quarantine, destination)
                        .await
                        .map_err(|error| {
                            io::Error::new(
                                error.kind(),
                                format!(
                                    "quarantined file for download {} did not match its part and could not be restored without clobbering {}: {error}",
                                    task.id,
                                    destination.display()
                                ),
                            )
                        })?;
                    let rollback_marker = cleanup_rollback_marker_path(temporary);
                    transition_cleanup_marker(marker, &rollback_marker).await?;
                    return self
                        .recover_rollback_obligation(task, &rollback_marker)
                        .await;
                }
                Err(_) => return Err(cleanup_ownership_error(task)),
            }
        }
        if !destination_exists {
            let rollback_marker = cleanup_rollback_marker_path(temporary);
            transition_cleanup_marker(marker, &rollback_marker).await?;
            return self
                .recover_rollback_obligation(task, &rollback_marker)
                .await;
        }

        self.file_ops
            .rename_noclobber(destination, &quarantine)
            .await?;
        let quarantined_marker = cleanup_quarantined_marker_path(temporary);
        transition_cleanup_marker(marker, &quarantined_marker).await?;
        self.recover_quarantined_obligation(task, &quarantined_marker)
            .await
    }

    async fn recover_moved_obligation(
        &self,
        task: &DownloadTaskView,
        marker: &Path,
    ) -> io::Result<()> {
        let temporary = Path::new(&task.temporary_path);
        if tokio::fs::try_exists(temporary).await? {
            return Err(cleanup_ownership_error(task));
        }
        let expected_identity = read_cleanup_marker_identity(marker).await?;
        let destination = Path::new(&task.destination_path);
        let quarantine = cleanup_quarantine_path(temporary);
        let destination_exists = tokio::fs::try_exists(destination).await?;
        let quarantine_exists = tokio::fs::try_exists(&quarantine).await?;

        if task.status == DownloadStatus::Completed {
            if quarantine_exists {
                if destination_exists
                    || !path_matches_identity(&quarantine, &expected_identity).await?
                {
                    return Err(cleanup_ownership_error(task));
                }
                self.file_ops
                    .rename_noclobber(&quarantine, destination)
                    .await?;
            } else if !destination_exists
                || !path_matches_identity(destination, &expected_identity).await?
            {
                return Err(cleanup_ownership_error(task));
            }
            let completed_marker = cleanup_completed_marker_path(temporary);
            transition_cleanup_marker(marker, &completed_marker).await?;
            return self
                .recover_completed_obligation(task, &completed_marker)
                .await;
        }

        if quarantine_exists {
            if destination_exists {
                return Err(quarantine_collision_error(task, &quarantine));
            }
            let quarantined_marker = cleanup_moved_quarantined_marker_path(temporary);
            transition_cleanup_marker(marker, &quarantined_marker).await?;
            return self
                .recover_moved_quarantined_obligation(task, &quarantined_marker)
                .await;
        }
        if !destination_exists {
            return Err(cleanup_ownership_error(task));
        }

        self.file_ops
            .rename_noclobber(destination, &quarantine)
            .await?;
        let quarantined_marker = cleanup_moved_quarantined_marker_path(temporary);
        transition_cleanup_marker(marker, &quarantined_marker).await?;
        self.recover_moved_quarantined_obligation(task, &quarantined_marker)
            .await
    }

    async fn recover_moved_quarantined_obligation(
        &self,
        task: &DownloadTaskView,
        marker: &Path,
    ) -> io::Result<()> {
        let temporary = Path::new(&task.temporary_path);
        if tokio::fs::try_exists(temporary).await? {
            return Err(cleanup_ownership_error(task));
        }
        let expected_identity = read_cleanup_marker_identity(marker).await?;
        let destination = Path::new(&task.destination_path);
        let quarantine = cleanup_quarantine_path(temporary);
        let destination_exists = tokio::fs::try_exists(destination).await?;
        let quarantine_exists = tokio::fs::try_exists(&quarantine).await?;

        if task.status == DownloadStatus::Completed {
            if quarantine_exists {
                if destination_exists
                    || !path_matches_identity(&quarantine, &expected_identity).await?
                {
                    return Err(cleanup_ownership_error(task));
                }
                self.file_ops
                    .rename_noclobber(&quarantine, destination)
                    .await?;
            } else if !destination_exists
                || !path_matches_identity(destination, &expected_identity).await?
            {
                return Err(cleanup_ownership_error(task));
            }
            let completed_marker = cleanup_completed_marker_path(temporary);
            transition_cleanup_marker(marker, &completed_marker).await?;
            return self
                .recover_completed_obligation(task, &completed_marker)
                .await;
        }

        if !quarantine_exists {
            if destination_exists {
                return Err(cleanup_ownership_error(task));
            }
            return remove_file_if_exists(marker).await;
        }
        if !path_matches_identity(&quarantine, &expected_identity).await? {
            if !destination_exists {
                self.file_ops
                    .rename_noclobber(&quarantine, destination)
                    .await?;
            }
            return Err(cleanup_ownership_error(task));
        }
        self.file_ops.remove_file(&quarantine).await?;
        remove_file_if_exists(marker).await
    }

    async fn recover_quarantined_obligation(
        &self,
        task: &DownloadTaskView,
        marker: &Path,
    ) -> io::Result<()> {
        let temporary = Path::new(&task.temporary_path);
        if !tokio::fs::try_exists(temporary).await? {
            return Err(cleanup_ownership_error(task));
        }
        let quarantine = cleanup_quarantine_path(temporary);
        if task.status == DownloadStatus::Completed {
            let destination = Path::new(&task.destination_path);
            if tokio::fs::try_exists(&quarantine).await? {
                if !files_share_identity(temporary, &quarantine).await? {
                    return Err(cleanup_ownership_error(task));
                }
                self.file_ops
                    .rename_noclobber(&quarantine, destination)
                    .await
                    .map_err(|error| {
                        io::Error::new(
                            error.kind(),
                            format!(
                                "completed download {} could not be restored from quarantine without clobbering {}: {error}",
                                task.id,
                                destination.display()
                            ),
                        )
                    })?;
            } else if !tokio::fs::try_exists(destination).await?
                || !files_share_identity(temporary, destination).await?
            {
                return Err(cleanup_ownership_error(task));
            }
            let completed_marker = cleanup_completed_marker_path(temporary);
            transition_cleanup_marker(marker, &completed_marker).await?;
            return self
                .recover_completed_obligation(task, &completed_marker)
                .await;
        }
        if !tokio::fs::try_exists(&quarantine).await? {
            let rollback_marker = cleanup_rollback_marker_path(temporary);
            transition_cleanup_marker(marker, &rollback_marker).await?;
            return self
                .recover_rollback_obligation(task, &rollback_marker)
                .await;
        }

        match files_share_identity(temporary, &quarantine).await {
            Ok(true) => match self.file_ops.remove_file(&quarantine).await {
                Ok(()) => {}
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                Err(error) => return Err(error),
            },
            Ok(false) => {
                let destination = Path::new(&task.destination_path);
                if let Err(error) = self
                    .file_ops
                    .rename_noclobber(&quarantine, destination)
                    .await
                {
                    return Err(io::Error::new(
                        error.kind(),
                        format!(
                            "quarantined file for download {} did not match its part and could not be restored without clobbering {}: {error}",
                            task.id,
                            destination.display()
                        ),
                    ));
                }
            }
            Err(error) => {
                return Err(io::Error::new(
                    error.kind(),
                    format!(
                        "cannot verify quarantined cleanup object for download {}: {error}",
                        task.id
                    ),
                ))
            }
        }

        let rollback_marker = cleanup_rollback_marker_path(temporary);
        transition_cleanup_marker(marker, &rollback_marker).await?;
        self.recover_rollback_obligation(task, &rollback_marker)
            .await
    }

    async fn recover_rollback_obligation(
        &self,
        task: &DownloadTaskView,
        marker: &Path,
    ) -> io::Result<()> {
        match self
            .file_ops
            .remove_file(Path::new(&task.temporary_path))
            .await
        {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
        remove_file_if_exists(marker).await
    }

    async fn recover_completed_obligation(
        &self,
        task: &DownloadTaskView,
        marker: &Path,
    ) -> io::Result<()> {
        if task.status != DownloadStatus::Completed {
            return Err(cleanup_ownership_error(task));
        }
        match self
            .file_ops
            .remove_file(Path::new(&task.temporary_path))
            .await
        {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
        remove_file_if_exists(marker).await
    }

    pub async fn pause(&self, task_id: &str) -> Result<DownloadTaskView, DownloadManagerError> {
        self.require_status(task_id, "pause", &[DownloadStatus::Downloading])
            .await?;
        let action_lock = self.action_lock(task_id).await?;
        let _action = action_lock.lock().await;
        self.require_status(task_id, "pause", &[DownloadStatus::Downloading])
            .await?;
        self.send_command(task_id, DownloadCommand::Pause).await?;
        self.wait_for_status(task_id, "pause", DownloadStatus::Paused)
            .await
    }

    pub async fn resume(&self, task_id: &str) -> Result<DownloadTaskView, DownloadManagerError> {
        self.require_status(task_id, "resume", &[DownloadStatus::Paused])
            .await?;
        let action_lock = self.action_lock(task_id).await?;
        let _action = action_lock.lock().await;
        self.require_status(task_id, "resume", &[DownloadStatus::Paused])
            .await?;
        self.send_command(task_id, DownloadCommand::Run).await?;
        self.wait_for_resume(task_id).await
    }

    pub async fn cancel(&self, task_id: &str) -> Result<DownloadTaskView, DownloadManagerError> {
        let task = self
            .require_status(
                task_id,
                "cancel",
                &[
                    DownloadStatus::Queued,
                    DownloadStatus::Downloading,
                    DownloadStatus::Paused,
                    DownloadStatus::Interrupted,
                ],
            )
            .await?;
        if task.status == DownloadStatus::Interrupted {
            // A pending marker may need the part to prove ownership on the next launch.
            ensure_cleanup_finished(&task).await?;
            if let Err(failure) = self.cancel_task(task_id).await {
                if failure.code == "disk_error" {
                    return Err(DownloadManagerError::CleanupRequired);
                }
                self.fail(task_id, failure).await;
                let failed = self.repo.get_download_task(task_id).await?;
                return Err(DownloadManagerError::InvalidState {
                    operation: "cancel",
                    status: failed.status,
                });
            }
            return self
                .wait_for_status(task_id, "cancel", DownloadStatus::Canceled)
                .await;
        }

        let action_lock = self.action_lock(task_id).await?;
        let _action = action_lock.lock().await;
        self.require_status(
            task_id,
            "cancel",
            &[
                DownloadStatus::Queued,
                DownloadStatus::Downloading,
                DownloadStatus::Paused,
            ],
        )
        .await?;
        self.send_command(task_id, DownloadCommand::Cancel).await?;
        self.wait_for_status(task_id, "cancel", DownloadStatus::Canceled)
            .await
    }

    pub async fn has_control(&self, task_id: &str) -> bool {
        let controls = self.controls.lock().await;
        controls.get(task_id).is_some_and(|control| {
            let _ = *control.command_tx.borrow();
            !control.join.is_finished()
        })
    }

    async fn require_status(
        &self,
        task_id: &str,
        operation: &'static str,
        allowed: &[DownloadStatus],
    ) -> Result<DownloadTaskView, DownloadManagerError> {
        let task: DownloadTaskView = self.repo.get_download_task(task_id).await?.into();
        if allowed.contains(&task.status) {
            Ok(task)
        } else {
            Err(DownloadManagerError::InvalidState {
                operation,
                status: task.status,
            })
        }
    }

    async fn action_lock(&self, task_id: &str) -> Result<Arc<Mutex<()>>, DownloadManagerError> {
        let controls = self.controls.lock().await;
        controls
            .get(task_id)
            .map(|control| control.action_lock.clone())
            .ok_or(DownloadManagerError::ControlUnavailable)
    }

    async fn send_command(
        &self,
        task_id: &str,
        command: DownloadCommand,
    ) -> Result<(), DownloadManagerError> {
        let (command_tx, accepting_commands) = {
            let controls = self.controls.lock().await;
            controls.get(task_id).map(|control| {
                (
                    control.command_tx.clone(),
                    control.accepting_commands.clone(),
                )
            })
        }
        .ok_or(DownloadManagerError::ControlUnavailable)?;
        if !accepting_commands.load(Ordering::Acquire) {
            return Err(DownloadManagerError::ControlUnavailable);
        }
        command_tx
            .send(command)
            .map_err(|_| DownloadManagerError::ControlUnavailable)
    }

    async fn wait_for_status(
        &self,
        task_id: &str,
        operation: &'static str,
        expected: DownloadStatus,
    ) -> Result<DownloadTaskView, DownloadManagerError> {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
        loop {
            let task: DownloadTaskView = self.repo.get_download_task(task_id).await?.into();
            if task.status == expected {
                return Ok(task);
            }
            if matches!(
                task.status,
                DownloadStatus::Completed | DownloadStatus::Failed | DownloadStatus::Canceled
            ) {
                return Err(DownloadManagerError::InvalidState {
                    operation,
                    status: task.status,
                });
            }
            if tokio::time::Instant::now() >= deadline {
                return Err(DownloadManagerError::ControlUnavailable);
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    }

    async fn wait_for_resume(
        &self,
        task_id: &str,
    ) -> Result<DownloadTaskView, DownloadManagerError> {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
        loop {
            let task: DownloadTaskView = self.repo.get_download_task(task_id).await?.into();
            if task.status != DownloadStatus::Paused {
                return Ok(task);
            }
            if tokio::time::Instant::now() >= deadline {
                return Err(DownloadManagerError::ControlUnavailable);
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    }

    async fn start_worker(self: &Arc<Self>, task_id: &str, transfer: TransferState) {
        let (command_tx, command_rx) = watch::channel(DownloadCommand::Run);
        let action_lock = Arc::new(Mutex::new(()));
        let accepting_commands = Arc::new(AtomicBool::new(true));
        let (start_tx, start_rx) = oneshot::channel();
        let manager = self.clone();
        let worker_id = task_id.to_owned();
        let worker_action_lock = action_lock.clone();
        let worker_accepting_commands = accepting_commands.clone();
        let join = tokio::spawn(async move {
            let _ = start_rx.await;
            manager
                .run_worker(
                    &worker_id,
                    transfer,
                    command_rx,
                    worker_action_lock,
                    worker_accepting_commands,
                )
                .await;
            manager.controls.lock().await.remove(&worker_id);
        });
        self.controls.lock().await.insert(
            task_id.to_owned(),
            DownloadControl {
                command_tx,
                join,
                action_lock,
                accepting_commands,
            },
        );
        let _ = start_tx.send(());
    }

    async fn run_worker(
        &self,
        task_id: &str,
        mut transfer: TransferState,
        mut command_rx: watch::Receiver<DownloadCommand>,
        action_lock: Arc<Mutex<()>>,
        accepting_commands: Arc<AtomicBool>,
    ) {
        loop {
            let command = *command_rx.borrow_and_update();
            match command {
                DownloadCommand::Run => match self
                    .download_once(
                        task_id,
                        &mut transfer,
                        &mut command_rx,
                        &action_lock,
                        &accepting_commands,
                    )
                    .await
                {
                    Ok(WorkerResult::Paused) => {}
                    Ok(WorkerResult::Canceled | WorkerResult::Completed) => return,
                    Err(failure) => {
                        self.fail(task_id, failure).await;
                        return;
                    }
                },
                DownloadCommand::Pause => {
                    if command_rx.changed().await.is_err() {
                        return;
                    }
                }
                DownloadCommand::Cancel => {
                    if let Err(failure) = self.cancel_task(task_id).await {
                        self.fail(task_id, failure).await;
                    }
                    return;
                }
            }
        }
    }

    async fn download_once(
        &self,
        task_id: &str,
        transfer: &mut TransferState,
        command_rx: &mut watch::Receiver<DownloadCommand>,
        action_lock: &Arc<Mutex<()>>,
        accepting_commands: &Arc<AtomicBool>,
    ) -> Result<WorkerResult, DownloadFailure> {
        let task = self
            .repo
            .get_download_task(task_id)
            .await
            .map_err(repository_failure)?;
        let started = self
            .repo
            .mark_download_started(task_id, None)
            .await
            .map_err(repository_failure)?;
        self.notifier.notify(started);

        let temporary = PathBuf::from(&task.temporary_path);
        let destination = PathBuf::from(&task.destination_path);
        let part_length = tokio::fs::metadata(&temporary)
            .await
            .map_err(disk_failure)?
            .len();
        if part_length != task.bytes_written {
            return Err(DownloadFailure {
                code: "temporary_length_mismatch".into(),
                message: format!(
                    "temporary file length {part_length} differs from recorded progress {}",
                    task.bytes_written
                ),
            });
        }

        let client = {
            let network = self.network.read().await;
            if task.source_kind == "original" {
                network.canonical.clone()
            } else {
                network.no_proxy.clone()
            }
        };
        let mut send = Box::pin(request_download(&client, &task, transfer.etag.as_ref()));
        let (response, range) = loop {
            tokio::select! {
                biased;
                changed = command_rx.changed() => {
                    if changed.is_err() {
                        return Err(control_closed_failure());
                    }
                    let command = *command_rx.borrow_and_update();
                    match command {
                        DownloadCommand::Pause => {
                            drop(send);
                            return self.pause_task(task_id, task.bytes_written, task.total_bytes, None).await;
                        }
                        DownloadCommand::Cancel => {
                            drop(send);
                            return self.cancel_task(task_id).await;
                        }
                        DownloadCommand::Run => {}
                    }
                }
                result = &mut send => break result?,
            }
        };

        drop(send);
        let (base_length, total, expected_body_length) = match range {
            Some(range) => (range.start, Some(range.total), Some(range.total - range.start)),
            None => (0, response.content_length(), response.content_length()),
        };
        let restarted = part_length > 0 && base_length == 0;
        let rollback_total = if restarted { total } else { task.total_bytes };

        let mut options = tokio::fs::OpenOptions::new();
        options.write(true).read(transfer.sha256.is_some());
        if base_length == 0 {
            options.truncate(true);
        } else {
            options.append(true);
        }
        let mut file = options.open(&temporary).await.map_err(disk_failure)?;
        transfer.etag = strong_etag(&response).cloned();
        let mut last_persisted_bytes = task.bytes_written;
        let mut last_persisted_total = task.total_bytes;
        if restarted || (part_length == 0 && task.total_bytes.is_some() && task.total_bytes != total) {
            let mut snapshot = self
                .repo
                .reset_download_progress(task_id, 0, total)
                .await
                .map_err(repository_failure)?;
            if restarted {
                snapshot.error_code = Some("range_restarted".into());
                snapshot.error_message = Some(
                    "Could not safely resume this file. Download restarted from zero.".into(),
                );
            }
            self.notifier.notify(snapshot);
            last_persisted_bytes = 0;
            last_persisted_total = total;
        }

        let mut stream = response.bytes_stream();
        let mut bytes_written = base_length;
        let mut received = 0_u64;
        let mut last_progress = self.clock.now();
        loop {
            tokio::select! {
                biased;
                changed = command_rx.changed() => {
                    if changed.is_err() {
                        return Err(control_closed_failure());
                    }
                    let command = *command_rx.borrow_and_update();
                    match command {
                        DownloadCommand::Pause => {
                            drop(stream);
                            return self.pause_task(task_id, bytes_written, total, Some(&mut file)).await;
                        }
                        DownloadCommand::Cancel => {
                            drop(stream);
                            drop(file);
                            return self.cancel_task(task_id).await;
                        }
                        DownloadCommand::Run => {}
                    }
                }
                next = stream.next() => {
                    let Some(chunk) = next else { break; };
                    let chunk = match chunk {
                        Ok(chunk) => chunk,
                        Err(error) => {
                            if let Some(expected) = expected_body_length {
                                self.rollback_transfer(task_id, &mut file, base_length, rollback_total).await?;
                                return Err(content_length_failure(expected, received));
                            }
                            return Err(network_failure(error));
                        }
                    };
                    file.write_all(&chunk).await.map_err(disk_failure)?;
                    let chunk_length = chunk.len() as u64;
                    received = received.checked_add(chunk_length).ok_or_else(content_range_failure)?;
                    bytes_written = bytes_written.checked_add(chunk_length).ok_or_else(content_range_failure)?;
                    if expected_body_length.is_some_and(|expected| received > expected) {
                        self.rollback_transfer(task_id, &mut file, base_length, rollback_total).await?;
                        return Err(content_length_failure(expected_body_length.unwrap_or(0), received));
                    }
                    let now = self.clock.now();
                    if now.saturating_sub(last_progress) >= PROGRESS_INTERVAL {
                        let snapshot = self
                            .repo
                            .update_download_progress(task_id, bytes_written, total)
                            .await
                            .map_err(repository_failure)?;
                        self.notifier.notify(snapshot);
                        last_persisted_bytes = bytes_written;
                        last_persisted_total = total;
                        last_progress = now;
                    }
                }
            }
        }
        drop(stream);

        if expected_body_length.is_some_and(|expected| received != expected) {
            self.rollback_transfer(task_id, &mut file, base_length, rollback_total)
                .await?;
            return Err(content_length_failure(
                expected_body_length.unwrap_or(0),
                received,
            ));
        }
        if bytes_written != last_persisted_bytes || total != last_persisted_total {
            let snapshot = self
                .repo
                .update_download_progress(task_id, bytes_written, total)
                .await
                .map_err(repository_failure)?;
            self.notifier.notify(snapshot);
        }
        file.flush().await.map_err(disk_failure)?;
        file.sync_all().await.map_err(disk_failure)?;
        // A pause at EOF must never request a range starting past the last byte.
        transfer.etag = None;
        let pending = if let Some(expected) = &transfer.sha256 {
            tokio::select! {
                biased;
                command = command_rx.wait_for(|cmd| *cmd != DownloadCommand::Run) => {
                    *command.map_err(|_| control_closed_failure())?
                }
                result = verify_sha256(&mut file, expected) => {
                    if !result.map_err(disk_failure)? {
                        return Err(DownloadFailure {
                            code: DownloadError::DigestMismatch.code().into(),
                            message: DownloadError::DigestMismatch.to_string(),
                        });
                    }
                    DownloadCommand::Run
                }
            }
        } else {
            *command_rx.borrow_and_update()
        };
        match pending {
            DownloadCommand::Pause => {
                return self
                    .pause_task(task_id, bytes_written, total, Some(&mut file))
                    .await;
            }
            DownloadCommand::Cancel => {
                drop(file);
                return self.cancel_task(task_id).await;
            }
            DownloadCommand::Run => {}
        }
        loop {
            tokio::select! {
                biased;
                changed = command_rx.changed() => {
                    if changed.is_err() {
                        return Err(control_closed_failure());
                    }
                    let command = *command_rx.borrow_and_update();
                    match command {
                        DownloadCommand::Pause => {
                            return self.pause_task(task_id, bytes_written, total, Some(&mut file)).await;
                        }
                        DownloadCommand::Cancel => {
                            drop(file);
                            return self.cancel_task(task_id).await;
                        }
                        DownloadCommand::Run => {}
                    }
                }
                guard = action_lock.lock() => {
                    let command = *command_rx.borrow_and_update();
                    if command == DownloadCommand::Run {
                        accepting_commands.store(false, Ordering::Release);
                        drop(guard);
                        break;
                    }
                    drop(guard);
                    match command {
                        DownloadCommand::Pause => {
                            return self.pause_task(task_id, bytes_written, total, Some(&mut file)).await;
                        }
                        DownloadCommand::Cancel => {
                            drop(file);
                            return self.cancel_task(task_id).await;
                        }
                        DownloadCommand::Run => unreachable!(),
                    }
                }
            }
        }
        let marker = cleanup_marker_path(&temporary);
        create_cleanup_marker(&marker).await?;
        let (published_marker, publish_phase) = match self
            .file_ops
            .hard_link(&temporary, &destination)
            .await
        {
            Ok(()) => {
                let linked_marker = cleanup_linked_marker_path(&temporary);
                transition_cleanup_marker(&marker, &linked_marker)
                    .await
                    .map_err(|error| {
                        cleanup_required(format!(
                            "failed to persist linked cleanup phase ({error})"
                        ))
                    })?;
                (linked_marker, CleanupMarkerPhase::Linked)
            }
            Err(link_error) if link_error.kind() == io::ErrorKind::AlreadyExists => {
                let failure = DownloadFailure {
                    code: "destination_exists".into(),
                    message: format!("destination already exists: {}", destination.display()),
                };
                return match remove_file_if_exists(&marker).await {
                    Ok(()) => Err(failure),
                    Err(marker_error) => Err(cleanup_required(format!(
                        "download link failed ({}); failed to clear cleanup marker ({marker_error})",
                        failure.message
                    ))),
                };
            }
            Err(_) => {
                let identity = match file_identity_token(&temporary).await {
                    Ok(identity) => identity,
                    Err(error) => {
                        let failure = disk_failure(error);
                        return match remove_file_if_exists(&marker).await {
                            Ok(()) => Err(failure),
                            Err(marker_error) => Err(cleanup_required(format!(
                                "failed to identify temporary download ({}); failed to clear cleanup marker ({marker_error})",
                                failure.message
                            ))),
                        };
                    }
                };
                if let Err(error) = write_cleanup_marker_identity(&marker, &identity).await {
                    let failure = disk_failure(error);
                    return match remove_file_if_exists(&marker).await {
                        Ok(()) => Err(failure),
                        Err(marker_error) => Err(cleanup_required(format!(
                            "failed to persist temporary download identity ({}); failed to clear cleanup marker ({marker_error})",
                            failure.message
                        ))),
                    };
                }
                if let Err(move_error) = self
                    .file_ops
                    .rename_noclobber(&temporary, &destination)
                    .await
                {
                    let failure = if move_error.kind() == io::ErrorKind::AlreadyExists {
                        DownloadFailure {
                            code: "destination_exists".into(),
                            message: format!(
                                "destination already exists: {}",
                                destination.display()
                            ),
                        }
                    } else {
                        disk_failure(move_error)
                    };
                    return match remove_file_if_exists(&marker).await {
                        Ok(()) => Err(failure),
                        Err(marker_error) => Err(cleanup_required(format!(
                            "download move failed ({}); failed to clear cleanup marker ({marker_error})",
                            failure.message
                        ))),
                    };
                }
                match path_matches_identity(&destination, &identity).await {
                    Ok(true) => {}
                    Ok(false) => {
                        let failure = disk_failure(io::Error::other(format!(
                            "moved destination identity changed: {}",
                            destination.display()
                        )));
                        return match remove_file_if_exists(&marker).await {
                            Ok(()) => Err(failure),
                            Err(marker_error) => Err(cleanup_required(format!(
                                "{}; failed to clear cleanup marker ({marker_error})",
                                failure.message
                            ))),
                        };
                    }
                    Err(error) if error.kind() == io::ErrorKind::NotFound => {
                        let failure = disk_failure(error);
                        return match remove_file_if_exists(&marker).await {
                            Ok(()) => Err(failure),
                            Err(marker_error) => Err(cleanup_required(format!(
                                "{}; failed to clear cleanup marker ({marker_error})",
                                failure.message
                            ))),
                        };
                    }
                    Err(error) => {
                        return Err(cleanup_required(format!(
                            "failed to verify moved destination identity ({error})"
                        )));
                    }
                }
                let moved_marker = cleanup_moved_marker_path(&temporary);
                transition_cleanup_marker(&marker, &moved_marker)
                    .await
                    .map_err(|error| {
                        cleanup_required(format!("failed to persist moved cleanup phase ({error})"))
                    })?;
                (moved_marker, CleanupMarkerPhase::Moved)
            }
        };
        let completed = match self
            .repo
            .update_download_status(task_id, DownloadStatus::Completed, None)
            .await
        {
            Ok(completed) => completed,
            Err(error) => {
                let rollback_task: DownloadTaskView = self
                    .repo
                    .get_download_task(task_id)
                    .await
                    .map_err(repository_failure)?
                    .into();
                let cleanup = match publish_phase {
                    CleanupMarkerPhase::Linked => {
                        self.recover_linked_obligation(&rollback_task, &published_marker)
                            .await
                    }
                    CleanupMarkerPhase::Moved => {
                        self.recover_moved_obligation(&rollback_task, &published_marker)
                            .await
                    }
                    _ => unreachable!(),
                };
                drop(file);
                if let Err(cleanup_error) = cleanup {
                    return Err(cleanup_required(format!(
                        "completed database transition failed ({error}); failed to quarantine and roll back completed file ({cleanup_error})"
                    )));
                }
                return Err(repository_failure(error));
            }
        };
        drop(file);
        let completed_marker = cleanup_completed_marker_path(&temporary);
        if transition_cleanup_marker(&published_marker, &completed_marker)
            .await
            .is_ok()
        {
            match self.file_ops.remove_file(&temporary).await {
                Ok(()) => {
                    let _ = remove_file_if_exists(&completed_marker).await;
                }
                Err(error) if error.kind() == io::ErrorKind::NotFound => {
                    let _ = remove_file_if_exists(&completed_marker).await;
                }
                Err(_) => {}
            }
        }
        self.notifier.notify(completed);
        Ok(WorkerResult::Completed)
    }

    async fn pause_task(
        &self,
        task_id: &str,
        bytes_written: u64,
        total: Option<u64>,
        file: Option<&mut tokio::fs::File>,
    ) -> Result<WorkerResult, DownloadFailure> {
        if let Some(file) = file {
            file.flush().await.map_err(disk_failure)?;
        }
        let progress = self
            .repo
            .update_download_progress(task_id, bytes_written, total)
            .await
            .map_err(repository_failure)?;
        self.notifier.notify(progress);
        let paused = self
            .repo
            .update_download_status(task_id, DownloadStatus::Paused, None)
            .await
            .map_err(repository_failure)?;
        self.notifier.notify(paused);
        Ok(WorkerResult::Paused)
    }

    async fn rollback_transfer(
        &self,
        task_id: &str,
        file: &mut tokio::fs::File,
        original_length: u64,
        original_total: Option<u64>,
    ) -> Result<(), DownloadFailure> {
        rollback_part(file, original_length).await?;
        let snapshot = self
            .repo
            .reset_download_progress(task_id, original_length, original_total)
            .await
            .map_err(repository_failure)?;
        self.notifier.notify(snapshot);
        Ok(())
    }

    async fn cancel_task(&self, task_id: &str) -> Result<WorkerResult, DownloadFailure> {
        let task = self
            .repo
            .get_download_task(task_id)
            .await
            .map_err(repository_failure)?;
        match self
            .file_ops
            .remove_file(Path::new(&task.temporary_path))
            .await
        {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(disk_failure(error)),
        }
        let canceled = self
            .repo
            .update_download_status(task_id, DownloadStatus::Canceled, None)
            .await
            .map_err(repository_failure)?;
        self.notifier.notify(canceled);
        Ok(WorkerResult::Canceled)
    }

    async fn fail(&self, task_id: &str, failure: DownloadFailure) {
        if !preserves_part(&failure.code) {
            if let Ok(task) = self.repo.get_download_task(task_id).await {
                let _ = self
                    .file_ops
                    .remove_file(Path::new(&task.temporary_path))
                    .await;
            }
        }
        if let Ok(failed) = self
            .repo
            .update_download_status(task_id, DownloadStatus::Failed, Some(failure))
            .await
        {
            self.notifier.notify(failed);
        }
    }
}

fn cleanup_marker_path_with_suffix(temporary: &Path, suffix: &str) -> PathBuf {
    let mut marker = temporary.as_os_str().to_os_string();
    marker.push(suffix);
    PathBuf::from(marker)
}

fn cleanup_marker_path(temporary: &Path) -> PathBuf {
    cleanup_marker_path_with_suffix(temporary, CLEANUP_MARKER_SUFFIX)
}

fn cleanup_linked_marker_path(temporary: &Path) -> PathBuf {
    cleanup_marker_path_with_suffix(temporary, CLEANUP_LINKED_MARKER_SUFFIX)
}

fn cleanup_moved_marker_path(temporary: &Path) -> PathBuf {
    cleanup_marker_path_with_suffix(temporary, CLEANUP_MOVED_MARKER_SUFFIX)
}

fn cleanup_quarantined_marker_path(temporary: &Path) -> PathBuf {
    cleanup_marker_path_with_suffix(temporary, CLEANUP_QUARANTINED_MARKER_SUFFIX)
}

fn cleanup_moved_quarantined_marker_path(temporary: &Path) -> PathBuf {
    cleanup_marker_path_with_suffix(temporary, CLEANUP_MOVED_QUARANTINED_MARKER_SUFFIX)
}

fn cleanup_rollback_marker_path(temporary: &Path) -> PathBuf {
    cleanup_marker_path_with_suffix(temporary, CLEANUP_ROLLBACK_MARKER_SUFFIX)
}

fn cleanup_completed_marker_path(temporary: &Path) -> PathBuf {
    cleanup_marker_path_with_suffix(temporary, CLEANUP_COMPLETED_MARKER_SUFFIX)
}

fn cleanup_quarantine_path(temporary: &Path) -> PathBuf {
    cleanup_marker_path_with_suffix(temporary, CLEANUP_QUARANTINE_SUFFIX)
}

async fn ensure_cleanup_finished(task: &DownloadTaskView) -> Result<(), DownloadManagerError> {
    match find_cleanup_marker(Path::new(&task.temporary_path)).await {
        Ok(None) => Ok(()),
        Ok(Some(_)) | Err(_) => Err(DownloadManagerError::CleanupRequired),
    }
}

async fn find_cleanup_marker(
    temporary: &Path,
) -> io::Result<Option<(PathBuf, CleanupMarkerPhase)>> {
    let candidates = [
        (cleanup_marker_path(temporary), CleanupMarkerPhase::Prepared),
        (
            cleanup_linked_marker_path(temporary),
            CleanupMarkerPhase::Linked,
        ),
        (
            cleanup_moved_marker_path(temporary),
            CleanupMarkerPhase::Moved,
        ),
        (
            cleanup_quarantined_marker_path(temporary),
            CleanupMarkerPhase::Quarantined,
        ),
        (
            cleanup_moved_quarantined_marker_path(temporary),
            CleanupMarkerPhase::MovedQuarantined,
        ),
        (
            cleanup_rollback_marker_path(temporary),
            CleanupMarkerPhase::Rollback,
        ),
        (
            cleanup_completed_marker_path(temporary),
            CleanupMarkerPhase::Completed,
        ),
    ];
    let mut found = None;
    for (path, phase) in candidates {
        if tokio::fs::try_exists(&path).await? {
            if found.is_some() {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    format!("multiple cleanup markers exist for {}", temporary.display()),
                ));
            }
            found = Some((path, phase));
        }
    }
    Ok(found)
}

async fn write_cleanup_marker_identity(marker: &Path, identity: &str) -> io::Result<()> {
    let mut file = tokio::fs::OpenOptions::new()
        .write(true)
        .truncate(true)
        .open(marker)
        .await?;
    file.write_all(identity.as_bytes()).await?;
    file.flush().await?;
    file.sync_all().await
}

async fn read_cleanup_marker_identity(marker: &Path) -> io::Result<String> {
    let identity = tokio::fs::read_to_string(marker).await?;
    if identity.is_empty() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("cleanup marker has no file identity: {}", marker.display()),
        ));
    }
    Ok(identity)
}

async fn transition_cleanup_marker(from: &Path, to: &Path) -> io::Result<()> {
    rename_noclobber(from, to).await?;
    tokio::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(to)
        .await?
        .sync_all()
        .await
}

async fn create_cleanup_marker(marker: &Path) -> Result<(), DownloadFailure> {
    let file = tokio::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(marker)
        .await
        .map_err(|error| {
            if error.kind() == io::ErrorKind::AlreadyExists {
                cleanup_required(format!(
                    "cleanup marker already exists: {}",
                    marker.display()
                ))
            } else {
                disk_failure(error)
            }
        })?;
    file.sync_all().await.map_err(disk_failure)
}

async fn remove_file_if_exists(path: &Path) -> io::Result<()> {
    match tokio::fs::remove_file(path).await {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error),
    }
}

fn cleanup_required(message: String) -> DownloadFailure {
    DownloadFailure {
        code: "cleanup_required".into(),
        message,
    }
}

fn cleanup_ownership_error(task: &DownloadTaskView) -> io::Error {
    io::Error::new(
        io::ErrorKind::InvalidData,
        format!("cannot prove cleanup ownership for download {}", task.id),
    )
}

fn quarantine_collision_error(task: &DownloadTaskView, quarantine: &Path) -> io::Error {
    io::Error::new(
        io::ErrorKind::AlreadyExists,
        format!(
            "cleanup quarantine already exists for download {}: {}",
            task.id,
            quarantine.display()
        ),
    )
}

#[cfg(windows)]
async fn rename_noclobber(from: &Path, to: &Path) -> io::Result<()> {
    let from = from.to_owned();
    let to = to.to_owned();
    tokio::task::spawn_blocking(move || windows_rename_noclobber(&from, &to))
        .await
        .map_err(|error| io::Error::other(format!("file quarantine task failed: {error}")))?
}

#[cfg(windows)]
fn windows_rename_noclobber(from: &Path, to: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;

    let mut from = from.as_os_str().encode_wide().collect::<Vec<_>>();
    let mut to = to.as_os_str().encode_wide().collect::<Vec<_>>();
    from.push(0);
    to.push(0);
    let result = unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), 0x0000_0008) };
    if result == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

#[cfg(target_os = "linux")]
async fn rename_noclobber(from: &Path, to: &Path) -> io::Result<()> {
    use std::os::unix::ffi::OsStrExt;
    let sync_path = to.to_owned();

    let from = std::ffi::CString::new(from.as_os_str().as_bytes())
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "source path contains NUL"))?;
    let to = std::ffi::CString::new(to.as_os_str().as_bytes()).map_err(|_| {
        io::Error::new(io::ErrorKind::InvalidInput, "destination path contains NUL")
    })?;
    let result = unsafe { renameat2(-100, from.as_ptr(), -100, to.as_ptr(), 1) };
    if result != 0 {
        return Err(io::Error::last_os_error());
    }
    sync_parent_directory(&sync_path).await
}

#[cfg(any(target_os = "macos", target_os = "ios"))]
async fn rename_noclobber(from: &Path, to: &Path) -> io::Result<()> {
    use std::os::unix::ffi::OsStrExt;
    let sync_path = to.to_owned();

    let from = std::ffi::CString::new(from.as_os_str().as_bytes())
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "source path contains NUL"))?;
    let to = std::ffi::CString::new(to.as_os_str().as_bytes()).map_err(|_| {
        io::Error::new(io::ErrorKind::InvalidInput, "destination path contains NUL")
    })?;
    let result = unsafe { renamex_np(from.as_ptr(), to.as_ptr(), 0x0000_0004) };
    if result != 0 {
        return Err(io::Error::last_os_error());
    }
    sync_parent_directory(&sync_path).await
}

#[cfg(unix)]
async fn sync_parent_directory(path: &Path) -> io::Result<()> {
    let parent = path.parent().ok_or_else(|| {
        io::Error::new(
            io::ErrorKind::InvalidInput,
            format!("path has no parent directory: {}", path.display()),
        )
    })?;
    let parent = parent.to_owned();
    tokio::task::spawn_blocking(move || std::fs::File::open(parent)?.sync_all())
        .await
        .map_err(|error| io::Error::other(format!("directory sync task failed: {error}")))?
}

#[cfg(not(any(windows, target_os = "linux", target_os = "macos", target_os = "ios")))]
async fn rename_noclobber(_from: &Path, _to: &Path) -> io::Result<()> {
    Err(io::Error::new(
        io::ErrorKind::Unsupported,
        "atomic no-clobber rename is unsupported on this platform",
    ))
}

#[cfg(target_os = "linux")]
unsafe extern "C" {
    fn renameat2(
        old_directory: i32,
        old_path: *const std::ffi::c_char,
        new_directory: i32,
        new_path: *const std::ffi::c_char,
        flags: u32,
    ) -> i32;
}

#[cfg(any(target_os = "macos", target_os = "ios"))]
unsafe extern "C" {
    fn renamex_np(
        old_path: *const std::ffi::c_char,
        new_path: *const std::ffi::c_char,
        flags: u32,
    ) -> i32;
}

#[cfg(unix)]
async fn file_identity_token(path: &Path) -> io::Result<String> {
    use std::os::unix::fs::MetadataExt;

    let metadata = tokio::fs::metadata(path).await?;
    // ctime changes when rename updates the directory entry, so it cannot identify the file across publish.
    Ok(format!(
        "unix:{}:{}:{}",
        metadata.dev(),
        metadata.ino(),
        metadata.len()
    ))
}

#[cfg(unix)]
async fn files_share_identity(left: &Path, right: &Path) -> io::Result<bool> {
    use std::os::unix::fs::MetadataExt;

    let left = tokio::fs::metadata(left).await?;
    let right = tokio::fs::metadata(right).await?;
    Ok(left.dev() == right.dev() && left.ino() == right.ino())
}

#[cfg(windows)]
#[repr(C)]
struct WindowsFileTime {
    low: u32,
    high: u32,
}

#[cfg(windows)]
#[repr(C)]
struct WindowsFileInformation {
    attributes: u32,
    creation_time: WindowsFileTime,
    last_access_time: WindowsFileTime,
    last_write_time: WindowsFileTime,
    volume_serial_number: u32,
    file_size_high: u32,
    file_size_low: u32,
    number_of_links: u32,
    file_index_high: u32,
    file_index_low: u32,
}

#[cfg(windows)]
#[link(name = "kernel32")]
unsafe extern "system" {
    fn GetFileInformationByHandle(
        file: *mut std::ffi::c_void,
        information: *mut WindowsFileInformation,
    ) -> i32;
    fn MoveFileExW(existing: *const u16, new: *const u16, flags: u32) -> i32;
}

#[cfg(windows)]
fn windows_file_identity(path: &Path) -> io::Result<(u32, u64, u64, u64)> {
    use std::os::windows::io::AsRawHandle;

    let file = std::fs::File::open(path)?;
    let mut information = std::mem::MaybeUninit::<WindowsFileInformation>::uninit();
    let result =
        unsafe { GetFileInformationByHandle(file.as_raw_handle(), information.as_mut_ptr()) };
    if result == 0 {
        return Err(io::Error::last_os_error());
    }
    let information = unsafe { information.assume_init() };
    let index =
        (u64::from(information.file_index_high) << 32) | u64::from(information.file_index_low);
    let creation = (u64::from(information.creation_time.high) << 32)
        | u64::from(information.creation_time.low);
    let size = (u64::from(information.file_size_high) << 32) | u64::from(information.file_size_low);
    Ok((information.volume_serial_number, index, creation, size))
}

#[cfg(windows)]
async fn file_identity_token(path: &Path) -> io::Result<String> {
    let path = path.to_owned();
    tokio::task::spawn_blocking(move || {
        let (volume, index, creation, size) = windows_file_identity(&path)?;
        Ok(format!("windows:{volume}:{index}:{creation}:{size}"))
    })
    .await
    .map_err(|error| io::Error::other(format!("file identity task failed: {error}")))?
}

#[cfg(windows)]
async fn files_share_identity(left: &Path, right: &Path) -> io::Result<bool> {
    let left = left.to_owned();
    let right = right.to_owned();
    tokio::task::spawn_blocking(move || {
        Ok(windows_file_identity(&left)? == windows_file_identity(&right)?)
    })
    .await
    .map_err(|error| io::Error::other(format!("file identity task failed: {error}")))?
}

#[cfg(not(any(unix, windows)))]
async fn file_identity_token(_path: &Path) -> io::Result<String> {
    Err(io::Error::new(
        io::ErrorKind::Unsupported,
        "filesystem identity is unsupported on this platform",
    ))
}

async fn path_matches_identity(path: &Path, expected: &str) -> io::Result<bool> {
    Ok(file_identity_token(path).await? == expected)
}

#[cfg(not(any(unix, windows)))]
async fn files_share_identity(_left: &Path, _right: &Path) -> io::Result<bool> {
    Err(io::Error::new(
        io::ErrorKind::Unsupported,
        "filesystem identity comparison is unsupported on this platform",
    ))
}

fn repository_failure(error: RepositoryError) -> DownloadFailure {
    DownloadFailure {
        code: "repository_error".into(),
        message: error.to_string(),
    }
}

fn network_failure(error: reqwest::Error) -> DownloadFailure {
    DownloadFailure {
        code: "network_error".into(),
        message: error.to_string(),
    }
}

fn disk_failure(error: io::Error) -> DownloadFailure {
    DownloadFailure {
        code: "disk_error".into(),
        message: error.to_string(),
    }
}

fn strong_etag(response: &reqwest::Response) -> Option<&HeaderValue> {
    let mut tags = response.headers().get_all(ETAG).into_iter();
    let tag = tags.next()?;
    // RFC 9110 entity-tag: one quoted opaque value, no weak prefix or list.
    let [b'"', opaque @ .., b'"'] = tag.as_bytes() else {
        return None;
    };
    if tags.next().is_some()
        || !opaque.iter().all(|&byte| matches!(byte, b'!' | b'#'..=b'~' | 0x80..=0xff))
    {
        return None;
    }
    Some(tag)
}

async fn request_download(
    client: &reqwest::Client,
    task: &DownloadTaskRecord,
    etag: Option<&HeaderValue>,
) -> Result<(reqwest::Response, Option<ContentRange>), DownloadFailure> {
    let mut validator = etag.filter(|_| task.bytes_written > 0 && task.total_bytes != Some(task.bytes_written));
    loop {
        let mut request = client.get(&task.resolved_url).header(ACCEPT_ENCODING, "identity");
        if let Some(tag) = validator {
            request = request
                .header(RANGE, format!("bytes={}-", task.bytes_written))
                .header(IF_RANGE, tag.clone());
        }
        let response = request.send().await.map_err(network_failure)?;
        let status = response.status();
        if !status.is_success() {
            return Err(DownloadFailure {
                code: "http_error".into(),
                message: format!("HTTP {}", status.as_u16()),
            });
        }
        if status == StatusCode::OK && !response.headers().contains_key(CONTENT_RANGE) {
            return Ok((response, None));
        }
        if status != StatusCode::PARTIAL_CONTENT || validator.is_none() {
            return Err(content_range_failure());
        }
        if strong_etag(&response) != validator {
            // Discard the entire untrusted 206. Only one unconditional GET is allowed.
            validator = None;
            continue;
        }
        let mut ranges = response.headers().get_all(CONTENT_RANGE).into_iter();
        let range = ranges
            .next()
            .and_then(|value| value.to_str().ok())
            .and_then(parse_content_range)
            .ok_or_else(content_range_failure)?;
        if ranges.next().is_some()
            || range.start != task.bytes_written
            || range.end < range.start
            || range.end.checked_add(1) != Some(range.total)
            || task.total_bytes.is_some_and(|known| known != range.total)
            || response.content_length().is_some_and(|length| length != range.total - range.start)
        {
            return Err(content_range_failure());
        }
        return Ok((response, Some(range)));
    }
}

fn parse_content_range(value: &str) -> Option<ContentRange> {
    let value = value.strip_prefix("bytes ")?;
    let (bounds, total) = value.split_once('/')?;
    let (start, end) = bounds.split_once('-')?;
    Some(ContentRange {
        start: start.parse().ok()?,
        end: end.parse().ok()?,
        total: total.parse().ok()?,
    })
}

async fn rollback_part(
    file: &mut tokio::fs::File,
    original_length: u64,
) -> Result<(), DownloadFailure> {
    file.set_len(original_length).await.map_err(disk_failure)?;
    file.flush().await.map_err(disk_failure)
}

fn content_range_failure() -> DownloadFailure {
    DownloadFailure {
        code: "content_range_mismatch".into(),
        message: "response range does not match the requested temporary file offset".into(),
    }
}

fn content_length_failure(expected: u64, actual: u64) -> DownloadFailure {
    DownloadFailure {
        code: "content_length_mismatch".into(),
        message: format!("response body length {actual} differs from expected length {expected}"),
    }
}

fn control_closed_failure() -> DownloadFailure {
    DownloadFailure {
        code: "download_control_unavailable".into(),
        message: "download control channel closed".into(),
    }
}

fn preserves_part(code: &str) -> bool {
    matches!(
        code,
        "temporary_length_mismatch"
            | "content_range_mismatch"
            | "content_length_mismatch"
            | "cleanup_required"
            | "destination_exists"
    )
}
