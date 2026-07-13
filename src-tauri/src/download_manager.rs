use crate::db::models::{DownloadFailure, DownloadStatus, DownloadTaskView};
use crate::db::repository::{Repository, RepositoryError};
use crate::downloads::{create_download_task, DownloadError};
use crate::network::NetworkClients;
use futures_util::StreamExt;
use std::collections::{HashMap, HashSet};
use std::io;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tempfile::TempPath;
use tokio::io::AsyncWriteExt;
use tokio::sync::{oneshot, watch, Mutex, RwLock};
use tokio::task::JoinHandle;

const PROGRESS_INTERVAL: Duration = Duration::from_millis(200);

pub trait DownloadNotifier: Send + Sync {
    fn notify(&self, task: DownloadTaskView);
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
    #[error("cannot {operation} download in state {status:?}")]
    InvalidState {
        operation: &'static str,
        status: DownloadStatus,
    },
    #[error("download worker is not available")]
    ControlUnavailable,
}

impl DownloadManagerError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::Repository(RepositoryError::NotFound) => "download_not_found",
            Self::Repository(_) => "download_repository_error",
            Self::Setup(error) => error.code(),
            Self::InvalidState { .. } => "invalid_download_state",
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
struct ContentRange {
    start: u64,
    end: u64,
    total: u64,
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
    controls: Mutex<HashMap<String, DownloadControl>>,
    notifier: Arc<dyn DownloadNotifier>,
    clock: Arc<dyn Clock>,
}

impl DownloadManager {
    pub fn new(
        repo: Repository,
        network: Arc<RwLock<NetworkClients>>,
        notifier: Arc<dyn DownloadNotifier>,
        clock: Arc<dyn Clock>,
    ) -> Arc<Self> {
        Arc::new(Self {
            repo,
            network,
            controls: Mutex::new(HashMap::new()),
            notifier,
            clock,
        })
    }

    pub async fn create(
        self: &Arc<Self>,
        asset_id: &str,
        source_id: &str,
    ) -> Result<DownloadTaskView, DownloadManagerError> {
        let task = create_download_task(&self.repo, asset_id, source_id).await?;
        self.notifier.notify(task.clone());
        self.start_worker(&task.id).await;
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
        self.create(&previous.asset_id, &previous.source_id).await
    }

    pub async fn recover_interrupted(
        &self,
    ) -> Result<Vec<DownloadTaskView>, DownloadManagerError> {
        let newly_interrupted = self.repo.interrupt_active_downloads().await?;
        let new_ids = newly_interrupted
            .into_iter()
            .map(|record| record.id)
            .collect::<HashSet<_>>();
        let candidates = self
            .repo
            .list_download_tasks()
            .await?
            .into_iter()
            .filter(|task| task.status == DownloadStatus::Interrupted)
            .collect::<Vec<_>>();
        let mut interrupted = Vec::with_capacity(new_ids.len());
        let mut cleanup_error = None;
        for view in candidates {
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
            if let Err(error) = tokio::fs::remove_file(&view.temporary_path).await {
                if error.kind() != io::ErrorKind::NotFound && cleanup_error.is_none() {
                    cleanup_error = Some(error);
                }
            }
            interrupted.push(view);
        }
        if let Some(error) = cleanup_error {
            Err(DownloadManagerError::Repository(RepositoryError::Io(error)))
        } else {
            Ok(interrupted)
        }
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
            if let Err(failure) = self.cancel_task(task_id).await {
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

    async fn action_lock(
        &self,
        task_id: &str,
    ) -> Result<Arc<Mutex<()>>, DownloadManagerError> {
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

    async fn start_worker(self: &Arc<Self>, task_id: &str) {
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
        let mut request = client.get(&task.resolved_url);
        if part_length > 0 {
            request = request.header(reqwest::header::RANGE, format!("bytes={part_length}-"));
        }
        let send = request.send();
        tokio::pin!(send);
        let response = loop {
            tokio::select! {
                biased;
                changed = command_rx.changed() => {
                    if changed.is_err() {
                        return Err(control_closed_failure());
                    }
                    let command = *command_rx.borrow_and_update();
                    match command {
                        DownloadCommand::Pause => {
                            return self.pause_task(task_id, task.bytes_written, task.total_bytes, None).await;
                        }
                        DownloadCommand::Cancel => return self.cancel_task(task_id).await,
                        DownloadCommand::Run => {}
                    }
                }
                result = &mut send => break result.map_err(network_failure)?,
            }
        };

        let status = response.status();
        if !status.is_success() {
            return Err(DownloadFailure {
                code: "http_error".into(),
                message: format!("HTTP {}", status.as_u16()),
            });
        }

        let mut base_length = part_length;
        let mut total = response.content_length();
        let mut expected_body_length = total;
        let mut restarted = false;
        if part_length > 0 {
            if status == reqwest::StatusCode::PARTIAL_CONTENT {
                let content_range = response
                    .headers()
                    .get(reqwest::header::CONTENT_RANGE)
                    .and_then(|value| value.to_str().ok())
                    .and_then(parse_content_range)
                    .ok_or_else(|| DownloadFailure {
                        code: "content_range_mismatch".into(),
                        message: "missing or invalid Content-Range".into(),
                    })?;
                let range_length = content_range
                    .end
                    .checked_sub(content_range.start)
                    .and_then(|length| length.checked_add(1))
                    .ok_or_else(content_range_failure)?;
                if content_range.start != part_length
                    || content_range.end.checked_add(1) != Some(content_range.total)
                    || task
                        .total_bytes
                        .is_some_and(|known| known != content_range.total)
                    || response
                        .content_length()
                        .is_some_and(|length| length != range_length)
                {
                    return Err(content_range_failure());
                }
                total = Some(content_range.total);
                expected_body_length = Some(range_length);
            } else if status == reqwest::StatusCode::OK {
                base_length = 0;
                restarted = true;
            } else {
                return Err(content_range_failure());
            }
        } else if status != reqwest::StatusCode::OK {
            return Err(content_range_failure());
        }

        let mut options = tokio::fs::OpenOptions::new();
        options.write(true);
        if base_length == 0 {
            options.truncate(true);
        } else {
            options.append(true);
        }
        let mut file = options.open(&temporary).await.map_err(disk_failure)?;
        let mut last_persisted_bytes = task.bytes_written;
        let mut last_persisted_total = task.total_bytes;
        if restarted {
            let mut snapshot = self
                .repo
                .reset_download_progress(task_id, 0, total)
                .await
                .map_err(repository_failure)?;
            snapshot.error_code = Some("range_restarted".into());
            snapshot.error_message = Some("server ignored Range; download restarted from zero".into());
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
                            return self.pause_task(task_id, bytes_written, total, Some(&mut file)).await;
                        }
                        DownloadCommand::Cancel => {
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
                                self.rollback_transfer(task_id, &mut file, base_length, task.total_bytes).await?;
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
                        self.rollback_transfer(task_id, &mut file, base_length, task.total_bytes).await?;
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

        if expected_body_length.is_some_and(|expected| received != expected) {
            self.rollback_transfer(task_id, &mut file, base_length, task.total_bytes).await?;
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
        let pending = *command_rx.borrow_and_update();
        match pending {
            DownloadCommand::Pause => {
                return self.pause_task(task_id, bytes_written, total, Some(&mut file)).await;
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
        drop(file);
        persist_noclobber(temporary, destination.clone()).await?;
        let completed = match self
            .repo
            .update_download_status(task_id, DownloadStatus::Completed, None)
            .await
        {
            Ok(completed) => completed,
            Err(error) => {
                match tokio::fs::remove_file(&destination).await {
                    Ok(()) => {}
                    Err(remove_error) if remove_error.kind() == io::ErrorKind::NotFound => {}
                    Err(remove_error) => return Err(disk_failure(remove_error)),
                }
                return Err(repository_failure(error));
            }
        };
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
        match tokio::fs::remove_file(&task.temporary_path).await {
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
                let _ = tokio::fs::remove_file(task.temporary_path).await;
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

async fn persist_noclobber(
    temporary: PathBuf,
    destination: PathBuf,
) -> Result<(), DownloadFailure> {
    tokio::task::spawn_blocking(move || {
        TempPath::from_path(temporary)
            .persist_noclobber(&destination)
            .map_err(|error| {
                if error.error.kind() == io::ErrorKind::AlreadyExists {
                    DownloadFailure {
                        code: "destination_exists".into(),
                        message: format!("destination already exists: {}", destination.display()),
                    }
                } else {
                    disk_failure(error.error)
                }
            })
    })
    .await
    .map_err(|error| DownloadFailure {
        code: "disk_error".into(),
        message: format!("file persistence task failed: {error}"),
    })?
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
        "temporary_length_mismatch" | "content_range_mismatch" | "content_length_mismatch"
    )
}
