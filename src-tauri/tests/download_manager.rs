use async_trait::async_trait;
use octopus_lib::db::models::{DownloadFailure, DownloadStatus, DownloadTaskView, NewDownloadTask};
use octopus_lib::db::repository::{Repository, RepositoryError};
use octopus_lib::download_manager::{
    Clock, DownloadFileOps, DownloadManager, DownloadManagerError, DownloadNotifier,
};
use octopus_lib::downloads::create_download_task;
use octopus_lib::network::NetworkClients;
use octopus_lib::providers::{CanonicalAsset, CanonicalRelease, SourceKind};
use octopus_lib::resolve_download_folder;
use octopus_lib::settings::SettingsRecord;
use sqlx::{Connection, SqliteConnection};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{self, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
#[cfg(windows)]
use std::process::Command;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Condvar, Mutex as StdMutex};
use std::thread;
use std::time::Duration;
use tokio::sync::{Notify, RwLock};
#[test]
fn tauri_contract_exposes_snapshot_commands_and_controlled_folder_opening() {
    let source =
        fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("src/lib.rs")).unwrap();

    assert!(source.contains("const DOWNLOAD_CHANGED_EVENT: &str = \"download://changed\";"));
    assert!(source.contains("app.emit(DOWNLOAD_CHANGED_EVENT, task)"));
    for signature in [
        "async fn start_download(",
        "async fn list_downloads(",
        "async fn pause_download(",
        "async fn resume_download(",
        "async fn cancel_download(",
        "async fn retry_download(",
    ] {
        assert!(
            source.contains(signature),
            "missing snapshot command {signature}"
        );
    }
    assert!(source.contains("Result<DownloadTaskView, CommandError>"));
    assert!(source.contains("Result<Vec<DownloadTaskView>, CommandError>"));
    assert!(source.contains("async fn save_download_settings("));
    let open_parameters = source
        .split("async fn open_download_folder(")
        .nth(1)
        .and_then(|tail| tail.split(") -> Result<(), CommandError>").next())
        .expect("open_download_folder signature must be present");
    let open_parameters = open_parameters
        .chars()
        .filter(|character| !character.is_whitespace())
        .collect::<String>();
    assert_eq!(
        open_parameters.trim_end_matches(','),
        "task_id:Option<String>,app:tauri::AppHandle,state:tauri::State<'_,AppState>",
        "frontend command must not accept any arbitrary path parameter"
    );

    let handler = source.split("tauri::generate_handler![").nth(1).unwrap();
    for command in [
        "start_download",
        "list_downloads",
        "pause_download",
        "resume_download",
        "cancel_download",
        "retry_download",
        "save_download_settings",
        "open_download_folder",
    ] {
        assert!(handler.contains(command), "handler missing {command}");
    }
    assert!(
        !handler.contains("download_asset"),
        "legacy handler must be removed"
    );
    assert!(
        source
            .matches("let _command_guard = state.settings_command_lock.lock().await;")
            .count()
            >= 4,
        "settings saves must serialize runtime and manager-client publication"
    );
    assert!(
        !source.contains("expect(\"failed to resolve download directory\")"),
        "missing system directory must remain a command error, not abort setup"
    );

    let recovery = source.find("recover_interrupted()").unwrap();
    let managed = source.find("app.manage(AppState").unwrap();
    assert!(
        recovery < managed,
        "recovery must finish before AppState is managed"
    );
}

#[tokio::test]
async fn manager_uses_runtime_fallback_until_a_custom_directory_is_saved() {
    let fallback = tempfile::tempdir().unwrap();
    let custom = tempfile::tempdir().unwrap();
    let expected_fallback = fs::canonicalize(fallback.path()).unwrap();
    let expected_custom = fs::canonicalize(custom.path()).unwrap();
    let (manager, repo, _notifier, asset_id) = manager_fixture(
        "http://127.0.0.1:9/unreachable",
        fallback.path(),
        Arc::new(StepClock::new(0, 0)),
    )
    .await;
    let mut settings = repo.get_settings().await.unwrap();
    settings.download_directory = None;
    repo.persist_settings(&settings).await.unwrap();

    let unavailable_manager = DownloadManager::new(
        repo.clone(),
        Arc::new(RwLock::new(NetworkClients::build(&settings).unwrap())),
        Arc::new(RecordingNotifier::default()),
        Arc::new(StepClock::new(0, 0)),
        None,
    );
    let unavailable = unavailable_manager
        .create(&asset_id, "original")
        .await
        .unwrap_err();
    assert_eq!(unavailable.code(), "download_directory_unavailable");
    assert_eq!(repo.get_settings().await.unwrap().download_directory, None);

    let fallback_task = manager.create(&asset_id, "original").await.unwrap();

    assert_eq!(
        Path::new(&fallback_task.destination_path).parent(),
        Some(expected_fallback.as_path())
    );
    assert_eq!(repo.get_settings().await.unwrap().download_directory, None);

    settings.download_directory = Some(expected_custom.to_string_lossy().into_owned());
    repo.persist_settings(&settings).await.unwrap();
    let custom_task = manager.create(&asset_id, "original").await.unwrap();

    assert_eq!(
        Path::new(&custom_task.destination_path).parent(),
        Some(expected_custom.as_path())
    );
    let custom_without_fallback = unavailable_manager
        .create(&asset_id, "original")
        .await
        .unwrap();
    assert_eq!(
        Path::new(&custom_without_fallback.destination_path).parent(),
        Some(expected_custom.as_path())
    );
    assert_eq!(
        repo.get_settings()
            .await
            .unwrap()
            .download_directory
            .as_deref(),
        expected_custom.to_str()
    );
}

#[tokio::test]
async fn open_download_folder_allows_only_default_or_completed_task_parent() {
    let repo = Repository::new_in_memory().await.unwrap();
    let default_directory = tempfile::tempdir().unwrap();
    let completed_directory = tempfile::tempdir().unwrap();
    let expected_default = fs::canonicalize(default_directory.path()).unwrap();
    let expected_completed = fs::canonicalize(completed_directory.path()).unwrap();

    assert_eq!(
        resolve_download_folder(&repo, Some(expected_default.as_path()), None)
            .await
            .unwrap(),
        expected_default
    );

    let ordinary_file = default_directory.path().join("not-a-directory");
    fs::write(&ordinary_file, b"sentinel").unwrap();
    let invalid_default = resolve_download_folder(&repo, Some(&ordinary_file), None)
        .await
        .unwrap_err();
    assert_eq!(
        serde_json::to_value(invalid_default).unwrap()["code"],
        "invalid_download_directory"
    );

    let mut settings = repo.get_settings().await.unwrap();
    settings.download_directory = Some(expected_completed.to_string_lossy().into_owned());
    repo.persist_settings(&settings).await.unwrap();
    assert_eq!(
        resolve_download_folder(&repo, Some(expected_default.as_path()), None)
            .await
            .unwrap(),
        expected_completed
    );

    let unknown = resolve_download_folder(&repo, Some(expected_default.as_path()), Some("missing"))
        .await
        .unwrap_err();
    assert_eq!(
        serde_json::to_value(unknown).unwrap()["code"],
        "download_not_found"
    );

    let mut input = new_task("folder", "original");
    input.destination_path = completed_directory
        .path()
        .join("folder.zip")
        .to_string_lossy()
        .into_owned();
    input.temporary_path = completed_directory
        .path()
        .join(".folder.part")
        .to_string_lossy()
        .into_owned();
    let queued = repo.insert_download_task(&input).await.unwrap();
    let incomplete =
        resolve_download_folder(&repo, Some(expected_default.as_path()), Some(&queued.id))
            .await
            .unwrap_err();
    assert_eq!(
        serde_json::to_value(incomplete).unwrap()["code"],
        "download_not_completed"
    );

    repo.mark_download_started(&queued.id, None).await.unwrap();
    repo.update_download_status(&queued.id, DownloadStatus::Completed, None)
        .await
        .unwrap();
    assert_eq!(
        resolve_download_folder(&repo, Some(expected_default.as_path()), Some(&queued.id))
            .await
            .unwrap(),
        expected_completed
    );

    let parent_file = default_directory.path().join("completed-parent-is-file");
    fs::write(&parent_file, b"sentinel").unwrap();
    let mut invalid_parent = new_task("invalid-parent", "original");
    invalid_parent.destination_path = parent_file.join("asset.zip").to_string_lossy().into_owned();
    invalid_parent.temporary_path = parent_file
        .join(".asset.part")
        .to_string_lossy()
        .into_owned();
    let invalid_parent = repo.insert_download_task(&invalid_parent).await.unwrap();
    repo.mark_download_started(&invalid_parent.id, None)
        .await
        .unwrap();
    repo.update_download_status(&invalid_parent.id, DownloadStatus::Completed, None)
        .await
        .unwrap();
    let invalid_parent = resolve_download_folder(
        &repo,
        Some(expected_default.as_path()),
        Some(&invalid_parent.id),
    )
    .await
    .unwrap_err();
    assert_eq!(
        serde_json::to_value(invalid_parent).unwrap()["code"],
        "invalid_download_directory"
    );
}

#[tokio::test]
async fn create_task_reserves_incrementing_final_names_and_unique_hidden_parts() {
    let repo = Repository::new_in_memory().await.unwrap();
    let directory = tempfile::tempdir().unwrap();
    let asset_id = reservation_fixture(&repo, directory.path(), "octopus.zip").await;
    let expected_directory = fs::canonicalize(directory.path()).unwrap();

    let first = create_download_task(&repo, &asset_id, "original")
        .await
        .unwrap();
    let second = create_download_task(&repo, &asset_id, "original")
        .await
        .unwrap();
    let third = create_download_task(&repo, &asset_id, "original")
        .await
        .unwrap();

    assert_eq!(first.file_name, "octopus.zip");
    assert_eq!(second.file_name, "octopus (1).zip");
    assert_eq!(third.file_name, "octopus (2).zip");
    for task in [&first, &second, &third] {
        let destination = PathBuf::from(&task.destination_path);
        let temporary = PathBuf::from(&task.temporary_path);
        assert_eq!(destination.parent(), Some(expected_directory.as_path()));
        assert_eq!(temporary.parent(), Some(expected_directory.as_path()));
        assert_eq!(
            temporary.file_name().and_then(|name| name.to_str()),
            Some(format!(".{}.{}.octopus-part", task.file_name, task.id).as_str())
        );
        assert!(!destination.exists());
        assert!(temporary.is_file());
    }
}

#[tokio::test]
async fn create_task_ignores_part_reserved_for_a_longer_prefixed_name() {
    let repo = Repository::new_in_memory().await.unwrap();
    let directory = tempfile::tempdir().unwrap();
    let asset_id = reservation_fixture(&repo, directory.path(), "octopus.zip").await;
    let unrelated = directory.path().join(format!(
        ".octopus.zip.extra.{}.octopus-part",
        uuid::Uuid::new_v4()
    ));
    fs::write(&unrelated, b"other task").unwrap();

    let task = create_download_task(&repo, &asset_id, "original")
        .await
        .unwrap();

    assert_eq!(task.file_name, "octopus.zip");
    assert_eq!(fs::read(unrelated).unwrap(), b"other task");
}

#[tokio::test]
async fn create_task_concurrently_reserves_unique_names_without_clobbering() {
    let repo = Repository::new_in_memory().await.unwrap();
    let directory = tempfile::tempdir().unwrap();
    let asset_id = reservation_fixture(&repo, directory.path(), "octopus.zip").await;
    let mut joins = Vec::new();
    for _ in 0..16 {
        let repo = repo.clone();
        let asset_id = asset_id.clone();
        joins.push(tokio::spawn(async move {
            create_download_task(&repo, &asset_id, "original").await
        }));
    }

    let mut tasks = Vec::new();
    for join in joins {
        tasks.push(join.await.unwrap().unwrap());
    }
    let final_names = tasks
        .iter()
        .map(|task| task.file_name.clone())
        .collect::<HashSet<_>>();
    let temporary_paths = tasks
        .iter()
        .map(|task| task.temporary_path.clone())
        .collect::<HashSet<_>>();

    assert_eq!(final_names.len(), tasks.len());
    assert_eq!(temporary_paths.len(), tasks.len());
    assert!(tasks
        .iter()
        .all(|task| Path::new(&task.temporary_path).is_file()));
    assert!(tasks
        .iter()
        .all(|task| !Path::new(&task.destination_path).exists()));
}

#[tokio::test]
async fn create_task_sanitizes_untrusted_asset_names_inside_the_default_directory() {
    for asset_name in [
        "../escape.zip",
        "..\\escape.zip",
        "/absolute/escape.zip",
        "C:\\absolute\\escape.zip",
        "..",
    ] {
        let repo = Repository::new_in_memory().await.unwrap();
        let directory = tempfile::tempdir().unwrap();
        let asset_id = reservation_fixture(&repo, directory.path(), asset_name).await;
        let expected_directory = fs::canonicalize(directory.path()).unwrap();

        let task = create_download_task(&repo, &asset_id, "original")
            .await
            .unwrap();
        let destination = PathBuf::from(&task.destination_path);
        let temporary = PathBuf::from(&task.temporary_path);

        assert_eq!(
            destination.parent(),
            Some(expected_directory.as_path()),
            "source name: {asset_name}"
        );
        assert_eq!(
            temporary.parent(),
            Some(expected_directory.as_path()),
            "source name: {asset_name}"
        );
        assert!(
            !task.file_name.contains(['/', '\\']),
            "source name: {asset_name}"
        );
        assert!(!task.file_name.contains(".."), "source name: {asset_name}");
        assert_eq!(Path::new(&task.file_name).components().count(), 1);
        assert!(temporary.is_file());
    }
}

#[tokio::test]
async fn create_task_rejects_missing_and_non_directory_defaults_without_artifacts() {
    let parent = tempfile::tempdir().unwrap();
    let missing = parent.path().join("missing");
    let file = parent.path().join("not-a-directory");
    fs::write(&file, b"sentinel").unwrap();

    for invalid in [&missing, &file] {
        let repo = Repository::new_in_memory().await.unwrap();
        let asset_id = reservation_fixture(&repo, invalid, "octopus.zip").await;

        let error = create_download_task(&repo, &asset_id, "original")
            .await
            .unwrap_err();

        assert_eq!(error.code(), "invalid_download_directory");
        assert!(repo.list_download_tasks().await.unwrap().is_empty());
    }
    assert_eq!(fs::read(file).unwrap(), b"sentinel");
    assert!(!missing.exists());
}

#[cfg(windows)]
#[tokio::test]
async fn create_task_rejects_an_existing_unwritable_default_directory() {
    let repo = Repository::new_in_memory().await.unwrap();
    let directory = tempfile::tempdir().unwrap();
    let asset_id = reservation_fixture(&repo, directory.path(), "octopus.zip").await;
    let denied = WindowsWriteDeniedDirectory::new(directory.path());

    let error = create_download_task(&repo, &asset_id, "original")
        .await
        .unwrap_err();

    denied.restore();
    assert_eq!(error.code(), "invalid_download_directory");
    assert!(repo.list_download_tasks().await.unwrap().is_empty());
    assert!(fs::read_dir(directory.path()).unwrap().next().is_none());
}

#[tokio::test]
async fn create_task_removes_its_reserved_part_when_database_insert_fails() {
    let root = tempfile::tempdir().unwrap();
    let database = root.path().join("octopus.sqlite");
    let directory = root.path().join("downloads");
    fs::create_dir(&directory).unwrap();
    let repo = Repository::new_file(&database).await.unwrap();
    let asset_id = reservation_fixture(&repo, &directory, "octopus.zip").await;
    let mut connection = SqliteConnection::connect(&format!("sqlite:{}", database.display()))
        .await
        .unwrap();
    sqlx::query("DROP TABLE download_tasks")
        .execute(&mut connection)
        .await
        .unwrap();

    let error = create_download_task(&repo, &asset_id, "original")
        .await
        .unwrap_err();

    assert_eq!(error.code(), "download_failed");
    assert!(fs::read_dir(directory).unwrap().next().is_none());
}

#[tokio::test]
async fn repository_inserts_and_lists_complete_snapshots_newest_first() {
    let repo = Repository::new_in_memory().await.unwrap();
    let first = repo
        .insert_download_task(&new_task("first", "original"))
        .await
        .unwrap();
    let second = repo
        .insert_download_task(&new_task("second", "mirror"))
        .await
        .unwrap();

    let listed = repo.list_download_tasks().await.unwrap();
    assert_eq!(listed.len(), 2);
    assert!(listed.windows(2).all(|pair| {
        (pair[0].created_at.as_str(), pair[0].id.as_str())
            >= (pair[1].created_at.as_str(), pair[1].id.as_str())
    }));
    let by_file = listed
        .iter()
        .map(|task| (task.file_name.as_str(), task))
        .collect::<HashMap<_, _>>();
    assert_complete_snapshot(by_file["first.zip"], &first);
    assert_complete_snapshot(by_file["second.zip"], &second);

    let serialized = serde_json::to_value(&first).unwrap();
    assert_eq!(serialized["status"], "queued");
    assert_eq!(serialized["bytesWritten"], 0);
    assert!(serialized.get("bytes_written").is_none());
    assert!(serialized.get("completedAt").is_some());
}

#[tokio::test]
async fn repository_progress_updates_preserve_immutable_snapshot_and_enforce_state() {
    let repo = Repository::new_in_memory().await.unwrap();
    let inserted = repo
        .insert_download_task(&new_task("progress", "mirror"))
        .await
        .unwrap();
    let started = repo
        .mark_download_started(&inserted.id, Some(2_000))
        .await
        .unwrap();
    let progressed = repo
        .update_download_progress(&inserted.id, 750, Some(2_500))
        .await
        .unwrap();

    assert_immutable_snapshot(&progressed, &inserted);
    assert_eq!(started.status, DownloadStatus::Downloading);
    assert_eq!(progressed.status, DownloadStatus::Downloading);
    assert_eq!(progressed.bytes_written, 750);
    assert_eq!(progressed.total_bytes, Some(2_500));

    let paused = repo
        .update_download_status(&inserted.id, DownloadStatus::Paused, None)
        .await
        .unwrap();
    assert_eq!(paused.status, DownloadStatus::Paused);
    let error = repo
        .update_download_progress(&inserted.id, 800, None)
        .await
        .unwrap_err();
    assert!(matches!(
        error,
        RepositoryError::InvalidDownloadState {
            target: DownloadStatus::Downloading,
            ..
        }
    ));
}

#[tokio::test]
async fn repository_terminal_updates_store_completion_and_failure_details() {
    let repo = Repository::new_in_memory().await.unwrap();
    let completed = repo
        .insert_download_task(&new_task("completed", "original"))
        .await
        .unwrap();
    repo.mark_download_started(&completed.id, Some(10))
        .await
        .unwrap();
    let completed = repo
        .update_download_status(&completed.id, DownloadStatus::Completed, None)
        .await
        .unwrap();
    assert_eq!(completed.status, DownloadStatus::Completed);
    assert_eq!(completed.error_code, None);
    assert_eq!(completed.error_message, None);
    assert!(completed.completed_at.is_some());

    let failed = repo
        .insert_download_task(&new_task("failed", "mirror"))
        .await
        .unwrap();
    repo.mark_download_started(&failed.id, None).await.unwrap();
    let failed = repo
        .update_download_status(
            &failed.id,
            DownloadStatus::Failed,
            Some(DownloadFailure {
                code: "network_timeout".into(),
                message: "request timed out".into(),
            }),
        )
        .await
        .unwrap();
    assert_eq!(failed.status, DownloadStatus::Failed);
    assert_eq!(failed.error_code.as_deref(), Some("network_timeout"));
    assert_eq!(failed.error_message.as_deref(), Some("request timed out"));
    assert!(failed.completed_at.is_some());

    let queued = repo
        .insert_download_task(&new_task("queued", "original"))
        .await
        .unwrap();
    let error = repo
        .update_download_status(&queued.id, DownloadStatus::Completed, None)
        .await
        .unwrap_err();
    assert!(matches!(
        error,
        RepositoryError::InvalidDownloadState {
            target: DownloadStatus::Completed,
            ..
        }
    ));
}

#[tokio::test]
async fn repository_interrupts_only_active_tasks_and_preserves_progress() {
    let repo = Repository::new_in_memory().await.unwrap();
    let queued = repo
        .insert_download_task(&new_task("queued", "original"))
        .await
        .unwrap();

    let downloading = repo
        .insert_download_task(&new_task("downloading", "mirror"))
        .await
        .unwrap();
    repo.mark_download_started(&downloading.id, Some(1_000))
        .await
        .unwrap();
    repo.update_download_progress(&downloading.id, 400, None)
        .await
        .unwrap();

    let paused = repo
        .insert_download_task(&new_task("paused", "original"))
        .await
        .unwrap();
    repo.mark_download_started(&paused.id, Some(2_000))
        .await
        .unwrap();
    repo.update_download_progress(&paused.id, 900, None)
        .await
        .unwrap();
    repo.update_download_status(&paused.id, DownloadStatus::Paused, None)
        .await
        .unwrap();

    let completed = repo
        .insert_download_task(&new_task("completed-terminal", "original"))
        .await
        .unwrap();
    repo.mark_download_started(&completed.id, None)
        .await
        .unwrap();
    let completed = repo
        .update_download_status(&completed.id, DownloadStatus::Completed, None)
        .await
        .unwrap();

    let failed = repo
        .insert_download_task(&new_task("failed-terminal", "mirror"))
        .await
        .unwrap();
    repo.mark_download_started(&failed.id, None).await.unwrap();
    let failed = repo
        .update_download_status(
            &failed.id,
            DownloadStatus::Failed,
            Some(DownloadFailure {
                code: "disk_full".into(),
                message: "disk is full".into(),
            }),
        )
        .await
        .unwrap();

    let canceled = repo
        .insert_download_task(&new_task("canceled-terminal", "original"))
        .await
        .unwrap();
    let canceled = repo
        .update_download_status(&canceled.id, DownloadStatus::Canceled, None)
        .await
        .unwrap();

    let interrupted = repo.interrupt_active_downloads().await.unwrap();
    let by_id = interrupted
        .iter()
        .map(|task| (task.id.as_str(), task))
        .collect::<HashMap<_, _>>();
    assert_eq!(by_id.len(), 3);
    assert_eq!(
        by_id[queued.id.as_str()].status,
        DownloadStatus::Interrupted
    );
    assert_eq!(
        by_id[downloading.id.as_str()].status,
        DownloadStatus::Interrupted
    );
    assert_eq!(
        by_id[paused.id.as_str()].status,
        DownloadStatus::Interrupted
    );
    assert_eq!(by_id[downloading.id.as_str()].bytes_written, 400);
    assert_eq!(by_id[paused.id.as_str()].bytes_written, 900);
    assert_eq!(
        interrupted
            .iter()
            .map(|task| task.temporary_path.clone())
            .collect::<HashSet<_>>(),
        HashSet::from([
            queued.temporary_path.clone(),
            downloading.temporary_path.clone(),
            paused.temporary_path.clone(),
        ])
    );

    for task in [completed, failed, canceled] {
        let actual = repo.get_download_task(&task.id).await.unwrap();
        assert_eq!(actual.status, task.status);
        assert_eq!(actual.bytes_written, task.bytes_written);
        assert_eq!(actual.error_code, task.error_code);
        assert_eq!(actual.completed_at, task.completed_at);
    }
}

#[tokio::test]
async fn repository_snapshot_survives_project_deletion_without_foreign_keys() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("octopus.sqlite");
    let repo = Repository::new_file(&path).await.unwrap();
    let group = repo.ensure_default_group().await.unwrap();
    let project = repo
        .add_or_move_project(&group.id, SourceKind::Github, "owner", "repo")
        .await
        .unwrap();
    let original_release = release("old", "2020-01-01T00:00:00Z");
    let release_id = repo
        .upsert_release_with_assets(&project.id, &original_release)
        .await
        .unwrap();
    let asset_id = repo.get_release(&release_id).await.unwrap().assets[0]
        .id
        .clone();
    let mut task = new_task("historical", "original");
    task.asset_id = asset_id.clone();
    let inserted = repo.insert_download_task(&task).await.unwrap();

    let mut connection = SqliteConnection::connect(&format!("sqlite:{}", path.display()))
        .await
        .unwrap();
    sqlx::query("PRAGMA foreign_keys=ON")
        .execute(&mut connection)
        .await
        .unwrap();
    let deleted = sqlx::query("DELETE FROM projects WHERE id=?")
        .bind(&project.id)
        .execute(&mut connection)
        .await
        .unwrap();
    assert_eq!(deleted.rows_affected(), 1);

    assert!(repo.get_project_record(&project.id).await.is_err());
    assert!(repo.get_release(&release_id).await.is_err());
    assert_eq!(repo.count_assets_for_project(&project.id).await.unwrap(), 0);
    let historical = repo.get_download_task(&inserted.id).await.unwrap();
    assert_eq!(historical.asset_id, asset_id);
    assert_eq!(historical.project_name, "owner/repo");
    assert_eq!(historical.release_tag, "v1.0.0");
}

#[cfg(windows)]
struct WindowsWriteDeniedDirectory {
    path: PathBuf,
    restored: bool,
}

#[cfg(windows)]
impl WindowsWriteDeniedDirectory {
    fn new(path: &Path) -> Self {
        let output = Command::new("icacls")
            .arg(path)
            .args(["/deny", "*S-1-1-0:(W)", "/Q"])
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "icacls deny failed: {}{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        Self {
            path: path.to_owned(),
            restored: false,
        }
    }

    fn restore(mut self) {
        let output = Command::new("icacls")
            .arg(&self.path)
            .args(["/remove:d", "*S-1-1-0", "/Q"])
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "icacls restore failed: {}{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        self.restored = true;
    }
}

#[cfg(windows)]
impl Drop for WindowsWriteDeniedDirectory {
    fn drop(&mut self) {
        if !self.restored {
            let _ = Command::new("icacls")
                .arg(&self.path)
                .args(["/remove:d", "*S-1-1-0", "/Q"])
                .output();
        }
    }
}

async fn reservation_fixture(repo: &Repository, directory: &Path, asset_name: &str) -> String {
    let group = repo.ensure_default_group().await.unwrap();
    let project = repo
        .add_or_move_project(&group.id, SourceKind::Github, "octocat", "octopus")
        .await
        .unwrap();
    let release = CanonicalRelease {
        source: SourceKind::Github,
        external_id: "reservation-release".into(),
        tag_name: "v1.0.0".into(),
        title: Some("Reservation release".into()),
        original_body: String::new(),
        published_at: Some("2026-01-01T00:00:00Z".into()),
        source_url: None,
        author_name: None,
        is_draft: false,
        is_prerelease: false,
        metadata_json: "{}".into(),
        assets: vec![CanonicalAsset {
            external_id: "reservation-asset".into(),
            name: asset_name.into(),
            download_url: "https://downloads.example/octopus.zip".into(),
            content_type: Some("application/zip".into()),
            size_bytes: Some(1_000),
            download_count: Some(0),
        }],
    };
    let release_id = repo
        .upsert_release_with_assets(&project.id, &release)
        .await
        .unwrap();
    let mut settings = SettingsRecord::default();
    settings.download_directory = Some(directory.to_string_lossy().into_owned());
    repo.persist_settings(&settings).await.unwrap();
    repo.get_release(&release_id).await.unwrap().assets[0]
        .id
        .clone()
}

fn new_task(name: &str, source_kind: &str) -> NewDownloadTask {
    NewDownloadTask {
        asset_id: format!("asset-{name}"),
        project_name: "owner/repo".into(),
        release_tag: "v1.0.0".into(),
        file_name: format!("{name}.zip"),
        source_id: if source_kind == "original" {
            "original".into()
        } else {
            "mirror-one".into()
        },
        source_kind: source_kind.into(),
        source_name: (source_kind == "mirror").then(|| "Mirror One".into()),
        resolved_url: format!("https://downloads.example/{name}.zip"),
        destination_path: format!("D:/Downloads/{name}.zip"),
        temporary_path: format!("D:/Downloads/{name}.zip.part"),
        total_bytes: None,
    }
}

fn release(tag: &str, published_at: &str) -> CanonicalRelease {
    CanonicalRelease {
        source: SourceKind::Github,
        external_id: format!("release-{tag}"),
        tag_name: tag.into(),
        title: Some(tag.into()),
        original_body: String::new(),
        published_at: Some(published_at.into()),
        source_url: None,
        author_name: None,
        is_draft: false,
        is_prerelease: false,
        metadata_json: "{}".into(),
        assets: vec![CanonicalAsset {
            external_id: format!("asset-{tag}"),
            name: format!("{tag}.zip"),
            download_url: format!("https://downloads.example/{tag}.zip"),
            content_type: Some("application/zip".into()),
            size_bytes: Some(1_000),
            download_count: Some(0),
        }],
    }
}

fn assert_complete_snapshot(actual: &DownloadTaskView, expected: &DownloadTaskView) {
    assert_eq!(actual.id, expected.id);
    assert_immutable_snapshot(actual, expected);
    assert_eq!(actual.status, expected.status);
    assert_eq!(actual.bytes_written, expected.bytes_written);
    assert_eq!(actual.total_bytes, expected.total_bytes);
    assert_eq!(actual.error_code, expected.error_code);
    assert_eq!(actual.error_message, expected.error_message);
    assert_eq!(actual.created_at, expected.created_at);
    assert_eq!(actual.updated_at, expected.updated_at);
    assert_eq!(actual.completed_at, expected.completed_at);
}

fn assert_immutable_snapshot(actual: &DownloadTaskView, expected: &DownloadTaskView) {
    assert_eq!(actual.asset_id, expected.asset_id);
    assert_eq!(actual.project_name, expected.project_name);
    assert_eq!(actual.release_tag, expected.release_tag);
    assert_eq!(actual.file_name, expected.file_name);
    assert_eq!(actual.source_id, expected.source_id);
    assert_eq!(actual.source_kind, expected.source_kind);
    assert_eq!(actual.source_name, expected.source_name);
    assert_eq!(actual.resolved_url, expected.resolved_url);
    assert_eq!(actual.destination_path, expected.destination_path);
    assert_eq!(actual.temporary_path, expected.temporary_path);
}

#[tokio::test]
async fn worker_returns_queued_then_downloads_and_completes_without_frontend_lifetime() {
    let payload = Arc::new(b"octopus-background-download".to_vec());
    let response_payload = payload.clone();
    let server = LocalHttpServer::start(move |request, mut stream| {
        assert_eq!(request.path, "/asset");
        write_response(
            &mut stream,
            "200 OK",
            &[(&"Content-Length", response_payload.len().to_string())],
            &[response_payload.as_slice()],
            Duration::ZERO,
        );
    });
    let directory = tempfile::tempdir().unwrap();
    let (manager, repo, notifier, asset_id) = manager_fixture(
        &server.url("/asset"),
        directory.path(),
        Arc::new(StepClock::new(0, 250)),
    )
    .await;

    let queued = manager.create(&asset_id, "original").await.unwrap();

    assert_eq!(queued.status, DownloadStatus::Queued);
    assert!(!Path::new(&queued.destination_path).exists());
    let completed = wait_for_status(&repo, &queued.id, DownloadStatus::Completed).await;
    wait_for_control_removal(&manager, &queued.id).await;
    assert_eq!(completed.bytes_written, payload.len() as u64);
    assert_eq!(completed.total_bytes, Some(payload.len() as u64));
    assert_eq!(fs::read(&completed.destination_path).unwrap(), *payload);
    assert!(!Path::new(&completed.temporary_path).exists());
    assert_eq!(
        notifier.statuses(&queued.id),
        vec![
            DownloadStatus::Queued,
            DownloadStatus::Downloading,
            DownloadStatus::Downloading,
            DownloadStatus::Completed,
        ]
    );
}

#[tokio::test]
async fn completion_falls_back_to_atomic_move_when_hard_links_are_unsupported() {
    let payload = Arc::new(b"download-on-filesystem-without-hard-links".to_vec());
    let response_payload = payload.clone();
    let server = LocalHttpServer::start(move |_request, mut stream| {
        write_response(
            &mut stream,
            "200 OK",
            &[("Content-Length", response_payload.len().to_string())],
            &[response_payload.as_slice()],
            Duration::ZERO,
        );
    });
    let directory = tempfile::tempdir().unwrap();
    let (_unused, repo, _notifier, asset_id) = manager_fixture(
        &server.url("/no-hard-links"),
        directory.path(),
        Arc::new(StepClock::new(0, 250)),
    )
    .await;
    let settings = repo.get_settings().await.unwrap();
    let file_ops = Arc::new(FaultingFileOps::default());
    file_ops.reject_hard_links();
    let manager = DownloadManager::new_with_file_ops(
        repo.clone(),
        Arc::new(RwLock::new(NetworkClients::build(&settings).unwrap())),
        Arc::new(RecordingNotifier::default()),
        Arc::new(StepClock::new(0, 250)),
        Some(directory.path().to_path_buf()),
        file_ops,
    );

    let queued = manager.create(&asset_id, "original").await.unwrap();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    let terminal = loop {
        let task: DownloadTaskView = repo.get_download_task(&queued.id).await.unwrap().into();
        if matches!(
            task.status,
            DownloadStatus::Completed | DownloadStatus::Failed
        ) {
            break task;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "timed out waiting for terminal status: {task:?}"
        );
        tokio::time::sleep(Duration::from_millis(5)).await;
    };

    assert_eq!(
        terminal.status,
        DownloadStatus::Completed,
        "unexpected failure: {:?}",
        terminal.error_message
    );
    assert_eq!(fs::read(&terminal.destination_path).unwrap(), *payload);
    assert!(!Path::new(&terminal.temporary_path).exists());
}

#[tokio::test]
async fn move_fallback_never_claims_or_deletes_a_destination_replaced_after_publish() {
    let payload = Arc::new(b"owned-download".to_vec());
    let response_payload = payload.clone();
    let server = LocalHttpServer::start(move |_request, mut stream| {
        write_response(
            &mut stream,
            "200 OK",
            &[("Content-Length", response_payload.len().to_string())],
            &[response_payload.as_slice()],
            Duration::ZERO,
        );
    });
    let directory = tempfile::tempdir().unwrap();
    let (_unused, repo, _notifier, asset_id) = manager_fixture(
        &server.url("/move-replaced"),
        directory.path(),
        Arc::new(StepClock::new(0, 250)),
    )
    .await;
    let settings = repo.get_settings().await.unwrap();
    let external_contents = b"external-file-must-survive".to_vec();
    let destination = directory.path().join("manager.bin");
    let file_ops = Arc::new(FaultingFileOps::default());
    file_ops.reject_hard_links();
    file_ops.replace_destination_after_rename(external_contents.clone());
    let manager = DownloadManager::new_with_file_ops(
        repo.clone(),
        Arc::new(RwLock::new(NetworkClients::build(&settings).unwrap())),
        Arc::new(RecordingNotifier::default()),
        Arc::new(StepClock::new(0, 250)),
        Some(directory.path().to_path_buf()),
        file_ops,
    );

    let queued = manager.create(&asset_id, "original").await.unwrap();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    let terminal = loop {
        let task: DownloadTaskView = repo.get_download_task(&queued.id).await.unwrap().into();
        if matches!(
            task.status,
            DownloadStatus::Completed | DownloadStatus::Failed
        ) {
            break task;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "timed out waiting for terminal status: {task:?}"
        );
        tokio::time::sleep(Duration::from_millis(5)).await;
    };

    assert_eq!(terminal.status, DownloadStatus::Failed);
    assert_eq!(fs::read(destination).unwrap(), external_contents);
}

#[tokio::test]
async fn workers_for_different_tasks_run_concurrently() {
    let active = Arc::new(AtomicUsize::new(0));
    let maximum = Arc::new(AtomicUsize::new(0));
    let active_for_server = active.clone();
    let maximum_for_server = maximum.clone();
    let server = LocalHttpServer::start(move |_request, mut stream| {
        let current = active_for_server.fetch_add(1, Ordering::SeqCst) + 1;
        maximum_for_server.fetch_max(current, Ordering::SeqCst);
        thread::sleep(Duration::from_millis(120));
        write_response(
            &mut stream,
            "200 OK",
            &[(&"Content-Length", "4".into())],
            &[b"data"],
            Duration::ZERO,
        );
        active_for_server.fetch_sub(1, Ordering::SeqCst);
    });
    let directory = tempfile::tempdir().unwrap();
    let (manager, repo, _notifier, asset_id) = manager_fixture(
        &server.url("/asset"),
        directory.path(),
        Arc::new(StepClock::new(0, 250)),
    )
    .await;

    let first = manager.create(&asset_id, "original").await.unwrap();
    let second = manager.create(&asset_id, "original").await.unwrap();
    wait_for_status(&repo, &first.id, DownloadStatus::Completed).await;
    wait_for_status(&repo, &second.id, DownloadStatus::Completed).await;

    assert!(maximum.load(Ordering::SeqCst) >= 2);
    assert_eq!(fs::read(first.destination_path).unwrap(), b"data");
    assert_eq!(fs::read(second.destination_path).unwrap(), b"data");
}

#[tokio::test]
async fn worker_throttles_progress_and_keeps_unknown_content_length_none() {
    let chunks = Arc::new(vec![vec![b'x'; 8]; 8]);
    let chunks_for_server = chunks.clone();
    let server = LocalHttpServer::start(move |_request, mut stream| {
        let slices = chunks_for_server
            .iter()
            .map(Vec::as_slice)
            .collect::<Vec<_>>();
        write_response(
            &mut stream,
            "200 OK",
            &[],
            &slices,
            Duration::from_millis(5),
        );
    });
    let directory = tempfile::tempdir().unwrap();
    let (manager, repo, notifier, asset_id) = manager_fixture(
        &server.url("/stream"),
        directory.path(),
        Arc::new(StepClock::new(0, 50)),
    )
    .await;

    let queued = manager.create(&asset_id, "original").await.unwrap();
    let completed = wait_for_status(&repo, &queued.id, DownloadStatus::Completed).await;

    assert_eq!(completed.bytes_written, 64);
    assert_eq!(completed.total_bytes, None);
    let progress = notifier.downloading(&queued.id);
    assert!(progress
        .iter()
        .all(|snapshot| snapshot.total_bytes.is_none()));
    assert!(progress
        .iter()
        .any(|snapshot| snapshot.bytes_written > 0 && snapshot.bytes_written < 64));
    assert_eq!(progress.last().unwrap().bytes_written, 64);
    assert!(
        progress.len() <= 4,
        "progress was not throttled: {progress:?}"
    );
    assert!(
        progress
            .iter()
            .map(|snapshot| snapshot.updated_at.as_str())
            .collect::<HashSet<_>>()
            .len()
            >= 2
    );
}

#[tokio::test]
async fn pause_stops_the_response_and_preserves_exact_part_progress() {
    let payload = Arc::new(vec![0x41; 32 * 1_024]);
    let payload_for_server = payload.clone();
    let server = LocalHttpServer::start(move |_request, mut stream| {
        let chunks = payload_for_server.chunks(1_024).collect::<Vec<_>>();
        write_response(
            &mut stream,
            "200 OK",
            &[(&"Content-Length", payload_for_server.len().to_string())],
            &chunks,
            Duration::from_millis(10),
        );
    });
    let directory = tempfile::tempdir().unwrap();
    let (manager, repo, notifier, asset_id) = manager_fixture(
        &server.url("/pause"),
        directory.path(),
        Arc::new(StepClock::new(0, 250)),
    )
    .await;
    let task = manager.create(&asset_id, "original").await.unwrap();
    wait_for_temp_len(&task.temporary_path, 2 * 1_024).await;

    let paused = manager.pause(&task.id).await.unwrap();

    let paused_len = fs::metadata(&task.temporary_path).unwrap().len();
    assert_eq!(paused.status, DownloadStatus::Paused);
    assert_eq!(paused.bytes_written, paused_len);
    assert!(paused_len >= 2 * 1_024 && paused_len < payload.len() as u64);
    assert!(!Path::new(&task.destination_path).exists());
    tokio::time::sleep(Duration::from_millis(80)).await;
    assert_eq!(
        fs::metadata(&task.temporary_path).unwrap().len(),
        paused_len
    );
    assert_eq!(
        notifier.statuses(&task.id).last(),
        Some(&DownloadStatus::Paused)
    );
    let stored: DownloadTaskView = repo.get_download_task(&task.id).await.unwrap().into();
    assert_eq!(stored, paused);
}

#[tokio::test]
async fn resume_sends_exact_range_and_appends_only_a_valid_206_response() {
    let payload = Arc::new(
        (0..64 * 1_024)
            .map(|index| (index % 251) as u8)
            .collect::<Vec<_>>(),
    );
    let requests = Arc::new(StdMutex::new(Vec::new()));
    let payload_for_server = payload.clone();
    let requests_for_server = requests.clone();
    let server = LocalHttpServer::start(move |request, mut stream| {
        let range = request.headers.get("range").cloned();
        requests_for_server
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .push((range.clone(), request.headers.get("if-range").cloned()));
        if let Some(range) = range {
            let offset = range
                .strip_prefix("bytes=")
                .and_then(|value| value.strip_suffix('-'))
                .unwrap()
                .parse::<usize>()
                .unwrap();
            let remaining = &payload_for_server[offset..];
            write_response(
                &mut stream,
                "206 Partial Content",
                &[
                    ("ETag", "\"version-1\"".into()),
                    (&"Content-Length", remaining.len().to_string()),
                    (
                        &"Content-Range",
                        format!(
                            "bytes {offset}-{}/{}",
                            payload_for_server.len() - 1,
                            payload_for_server.len()
                        ),
                    ),
                ],
                &[remaining],
                Duration::ZERO,
            );
        } else {
            let chunks = payload_for_server.chunks(1_024).collect::<Vec<_>>();
            write_response(
                &mut stream,
                "200 OK",
                &[
                    ("ETag", "\"version-1\"".into()),
                    ("Content-Length", payload_for_server.len().to_string()),
                ],
                &chunks,
                Duration::from_millis(8),
            );
        }
    });
    let directory = tempfile::tempdir().unwrap();
    let (manager, repo, _notifier, asset_id) = manager_fixture(
        &server.url("/resume"),
        directory.path(),
        Arc::new(StepClock::new(0, 250)),
    )
    .await;
    let task = manager.create(&asset_id, "original").await.unwrap();
    wait_for_temp_len(&task.temporary_path, 4 * 1_024).await;
    let paused = manager.pause(&task.id).await.unwrap();

    manager.resume(&task.id).await.unwrap();
    let completed = wait_for_status(&repo, &task.id, DownloadStatus::Completed).await;

    assert_eq!(completed.bytes_written, payload.len() as u64);
    assert_eq!(completed.total_bytes, Some(payload.len() as u64));
    assert_eq!(fs::read(&completed.destination_path).unwrap(), *payload);
    assert!(!Path::new(&completed.temporary_path).exists());
    let requests = requests
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    assert_eq!(
        requests.as_slice(),
        &[
            (None, None),
            (Some(format!("bytes={}-", paused.bytes_written)), Some("\"version-1\"".into())),
        ]
    );
}

#[tokio::test]
async fn resume_restarts_safely_with_a_visible_hint_when_server_ignores_range() {
    let payload = Arc::new(vec![0x5a; 24 * 1_024]);
    let ranges = Arc::new(StdMutex::new(Vec::<Option<String>>::new()));
    let payload_for_server = payload.clone();
    let ranges_for_server = ranges.clone();
    let server = LocalHttpServer::start(move |request, mut stream| {
        let range = request.headers.get("range").cloned();
        ranges_for_server
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .push(range.clone());
        let chunks = payload_for_server.chunks(1_024).collect::<Vec<_>>();
        write_response(
            &mut stream,
            "200 OK",
            &[
                ("ETag", "\"version-1\"".into()),
                ("Content-Length", payload_for_server.len().to_string()),
            ],
            &chunks,
            if range.is_some() {
                Duration::ZERO
            } else {
                Duration::from_millis(8)
            },
        );
    });
    let directory = tempfile::tempdir().unwrap();
    let (manager, repo, notifier, asset_id) = manager_fixture(
        &server.url("/ignored-range"),
        directory.path(),
        Arc::new(StepClock::new(0, 250)),
    )
    .await;
    let task = manager.create(&asset_id, "original").await.unwrap();
    wait_for_temp_len(&task.temporary_path, 3 * 1_024).await;
    let paused = manager.pause(&task.id).await.unwrap();

    manager.resume(&task.id).await.unwrap();
    let completed = wait_for_status(&repo, &task.id, DownloadStatus::Completed).await;

    assert_eq!(completed.bytes_written, payload.len() as u64);
    assert_eq!(fs::read(&completed.destination_path).unwrap(), *payload);
    assert!(notifier.snapshots().iter().any(|snapshot| {
        snapshot.id == task.id
            && snapshot.status == DownloadStatus::Downloading
            && snapshot.error_code.as_deref() == Some("range_restarted")
    }));
    let ranges = ranges
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    assert_eq!(
        ranges.as_slice(),
        &[None, Some(format!("bytes={}-", paused.bytes_written))]
    );
}

#[tokio::test]
async fn resume_without_a_single_strong_etag_restarts_with_an_unconditional_get() {
    for tags in [
        vec![],
        vec!["W/\"old\""],
        vec!["unquoted"],
        vec!["\"invalid space\""],
        vec!["\"a\", \"b\""],
        vec!["\"a\"", "\"b\""],
    ] {
        assert_safe_restart(tags, None).await;
    }
}

#[tokio::test]
async fn resume_discards_changed_weak_or_missing_206_validator_before_full_restart() {
    for tags in [vec!["\"new\""], vec!["W/\"old\""], vec![]] {
        assert_safe_restart(vec!["\"old\""], Some(tags)).await;
    }
}

async fn assert_safe_restart(initial: Vec<&'static str>, partial: Option<Vec<&'static str>>) {
    let requests = Arc::new(StdMutex::new(Vec::new()));
    let recorded = requests.clone();
    let expect_range = partial.is_some();
    let server = LocalHttpServer::start(move |request, mut stream| {
        let number = {
            let mut requests = recorded.lock().unwrap();
            requests.push((request.headers.get("range").cloned(), request.headers.get("if-range").cloned()));
            requests.len()
        };
        if number == 1 {
            let mut headers = vec![("Content-Length", "6".into()), ("Last-Modified", "Sun, 06 Nov 1994 08:49:37 GMT".into())];
            headers.extend(initial.iter().map(|tag| ("ETag", (*tag).to_owned())));
            write_prefix_until_paused(&mut stream, &headers, b"old");
            return;
        }
        if number == 2 {
            if let Some(tags) = &partial {
                let mut headers = vec![("Content-Length", "3".into()), ("Content-Range", "bytes 3-5/6".into())];
                headers.extend(tags.iter().map(|tag| ("ETag", (*tag).to_owned())));
                write_response(&mut stream, "206 Partial Content", &headers, &[b"new"], Duration::ZERO);
                return;
            }
        }
        write_response(&mut stream, "200 OK", &[("ETag", "\"new\"".into())], &[b"newnew"], Duration::ZERO);
    });
    let directory = tempfile::tempdir().unwrap();
    let (manager, repo, notifier, asset_id) = manager_fixture(
        &server.url("/same-length-replacement"), directory.path(), Arc::new(StepClock::new(0, 250)),
    ).await;
    let task = manager.create(&asset_id, "original").await.unwrap();
    wait_for_temp_len(&task.temporary_path, 3).await;
    manager.pause(&task.id).await.unwrap();
    manager.resume(&task.id).await.unwrap();
    let completed = wait_for_status(&repo, &task.id, DownloadStatus::Completed).await;
    wait_for_control_removal(&manager, &task.id).await;
    assert_eq!(fs::read(&completed.destination_path).unwrap(), b"newnew");
    assert_eq!(completed.bytes_written, 6);
    assert_eq!(completed.total_bytes, None);
    let mut expected = vec![(None, None)];
    if expect_range {
        expected.push((Some("bytes=3-".to_owned()), Some("\"old\"".to_owned())));
    }
    expected.push((None, None));
    assert_eq!(*requests.lock().unwrap(), expected);
    let progress = notifier.downloading(&task.id);
    let notices: Vec<_> = progress.iter().filter(|s| s.error_code.as_deref() == Some("range_restarted")).collect();
    assert_eq!(notices.len(), 1);
    assert_eq!(notices[0].bytes_written, 0);
    assert_eq!(notices[0].total_bytes, None);
}

#[tokio::test]
async fn resumed_digest_covers_the_saved_prefix_and_uses_the_creation_snapshot() {
    let server = LocalHttpServer::start(move |request, mut stream| {
        if request.headers.contains_key("range") {
            write_response(
                &mut stream,
                "206 Partial Content",
                &[("ETag", "\"same\"".into()), ("Content-Range", "bytes 1-2/3".into())],
                &[b"bc"],
                Duration::ZERO,
            );
        } else {
            write_prefix_until_paused(
                &mut stream,
                &[("ETag", "\"same\"".into()), ("Content-Length", "3".into())],
                b"a",
            );
        }
    });
    let directory = tempfile::tempdir().unwrap();
    let url = server.url("/digest");
    let (manager, repo, _, asset_id) = manager_fixture(
        &url, directory.path(), Arc::new(StepClock::new(0, 250)),
    ).await;
    update_manager_release_url(&repo, &url, r#"{"assetDigests":{"manager-asset":"sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"}}"#).await;
    let intact = manager.create(&asset_id, "original").await.unwrap();
    let tampered = manager.create(&asset_id, "original").await.unwrap();
    for task in [&intact, &tampered] {
        wait_for_temp_len(&task.temporary_path, 1).await;
        manager.pause(&task.id).await.unwrap();
    }
    fs::write(&tampered.temporary_path, b"x").unwrap();
    update_manager_release_url(&repo, &url, "{}").await;
    manager.resume(&intact.id).await.unwrap();
    manager.resume(&tampered.id).await.unwrap();
    let completed = wait_for_status(&repo, &intact.id, DownloadStatus::Completed).await;
    let failed = wait_for_status(&repo, &tampered.id, DownloadStatus::Failed).await;
    assert_eq!(fs::read(completed.destination_path).unwrap(), b"abc");
    assert_eq!(failed.error_code.as_deref(), Some("digest_mismatch"));
    assert!(!Path::new(&failed.destination_path).exists());
    assert!(!Path::new(&failed.temporary_path).exists());
    assert_no_cleanup_markers_for_test(&failed.temporary_path);
}

#[tokio::test]
async fn resume_rejects_mismatched_content_range_without_appending() {
    let payload = Arc::new(vec![0x33; 20 * 1_024]);
    let payload_for_server = payload.clone();
    let ranges = Arc::new(StdMutex::new(Vec::<Option<String>>::new()));
    let ranges_for_server = ranges.clone();
    let server = LocalHttpServer::start(move |request, mut stream| {
        let range = request.headers.get("range").cloned();
        ranges_for_server
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .push(range.clone());
        if let Some(range) = range {
            let requested = range
                .strip_prefix("bytes=")
                .and_then(|value| value.strip_suffix('-'))
                .unwrap()
                .parse::<usize>()
                .unwrap();
            let wrong_start = requested + 1;
            let remaining = &payload_for_server[wrong_start..];
            write_response(
                &mut stream,
                "206 Partial Content",
                &[
                    ("ETag", "\"v1\"".into()),
                    (&"Content-Length", remaining.len().to_string()),
                    (
                        &"Content-Range",
                        format!(
                            "bytes {wrong_start}-{}/{}",
                            payload_for_server.len() - 1,
                            payload_for_server.len()
                        ),
                    ),
                ],
                &[remaining],
                Duration::ZERO,
            );
        } else {
            let chunks = payload_for_server.chunks(1_024).collect::<Vec<_>>();
            write_response(
                &mut stream,
                "200 OK",
                &[("ETag", "\"v1\"".into()), ("Content-Length", payload_for_server.len().to_string())],
                &chunks,
                Duration::from_millis(8),
            );
        }
    });
    let directory = tempfile::tempdir().unwrap();
    let (manager, repo, _notifier, asset_id) = manager_fixture(
        &server.url("/bad-range"),
        directory.path(),
        Arc::new(StepClock::new(0, 250)),
    )
    .await;
    let task = manager.create(&asset_id, "original").await.unwrap();
    wait_for_temp_len(&task.temporary_path, 2 * 1_024).await;
    let paused = manager.pause(&task.id).await.unwrap();
    let original_part = fs::read(&task.temporary_path).unwrap();

    manager.resume(&task.id).await.unwrap();
    let failed = wait_for_status(&repo, &task.id, DownloadStatus::Failed).await;

    assert_eq!(failed.error_code.as_deref(), Some("content_range_mismatch"));
    assert_eq!(fs::read(&task.temporary_path).unwrap(), original_part);
    assert!(!Path::new(&task.destination_path).exists());
    let ranges = ranges
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    assert_eq!(
        ranges.as_slice(),
        &[None, Some(format!("bytes={}-", paused.bytes_written))]
    );
}

#[tokio::test]
async fn cancel_stops_the_request_deletes_only_its_part_and_becomes_terminal() {
    let payload = Arc::new(vec![0x77; 48 * 1_024]);
    let payload_for_server = payload.clone();
    let server = LocalHttpServer::start(move |_request, mut stream| {
        let chunks = payload_for_server.chunks(1_024).collect::<Vec<_>>();
        write_response(
            &mut stream,
            "200 OK",
            &[(&"Content-Length", payload_for_server.len().to_string())],
            &chunks,
            Duration::from_millis(10),
        );
    });
    let directory = tempfile::tempdir().unwrap();
    let unrelated = directory.path().join("keep.me");
    fs::write(&unrelated, b"unrelated").unwrap();
    let (manager, repo, notifier, asset_id) = manager_fixture(
        &server.url("/cancel"),
        directory.path(),
        Arc::new(StepClock::new(0, 250)),
    )
    .await;
    let task = manager.create(&asset_id, "original").await.unwrap();
    wait_for_temp_len(&task.temporary_path, 2 * 1_024).await;

    let canceled = manager.cancel(&task.id).await.unwrap();

    assert_eq!(canceled.status, DownloadStatus::Canceled);
    assert_eq!(
        repo.get_download_task(&task.id).await.unwrap().status,
        DownloadStatus::Canceled
    );
    assert!(!Path::new(&task.temporary_path).exists());
    assert!(!Path::new(&task.destination_path).exists());
    assert_eq!(fs::read(unrelated).unwrap(), b"unrelated");
    assert_eq!(
        notifier.statuses(&task.id).last(),
        Some(&DownloadStatus::Canceled)
    );
    wait_for_control_removal(&manager, &task.id).await;
}

#[tokio::test]
async fn failure_on_short_content_length_rolls_back_and_never_creates_final_file() {
    let server = LocalHttpServer::start(move |_request, mut stream| {
        write_response(
            &mut stream,
            "200 OK",
            &[(&"Content-Length", "12".into())],
            &[b"short"],
            Duration::ZERO,
        );
    });
    let directory = tempfile::tempdir().unwrap();
    let (manager, repo, notifier, asset_id) = manager_fixture(
        &server.url("/short"),
        directory.path(),
        Arc::new(StepClock::new(0, 250)),
    )
    .await;

    let task = manager.create(&asset_id, "original").await.unwrap();
    let failed = wait_for_status(&repo, &task.id, DownloadStatus::Failed).await;

    assert_eq!(
        failed.error_code.as_deref(),
        Some("content_length_mismatch")
    );
    assert_eq!(failed.bytes_written, 0);
    assert_eq!(failed.total_bytes, None);
    assert_eq!(fs::metadata(&task.temporary_path).unwrap().len(), 0);
    assert!(!Path::new(&task.destination_path).exists());
    assert_eq!(
        notifier.statuses(&task.id).last(),
        Some(&DownloadStatus::Failed)
    );
    let failed_notice = notifier
        .snapshots()
        .iter()
        .find(|snapshot| snapshot.id == task.id && snapshot.status == DownloadStatus::Failed)
        .cloned()
        .unwrap();
    assert_eq!(failed_notice, failed);
}

#[tokio::test]
async fn failure_on_range_total_mismatch_keeps_the_original_part_unchanged() {
    let payload = Arc::new(vec![0x2a; 18 * 1_024]);
    let payload_for_server = payload.clone();
    let server = LocalHttpServer::start(move |request, mut stream| {
        if let Some(range) = request.headers.get("range") {
            let offset = range
                .strip_prefix("bytes=")
                .and_then(|value| value.strip_suffix('-'))
                .unwrap()
                .parse::<usize>()
                .unwrap();
            let remaining = &payload_for_server[offset..];
            write_response(
                &mut stream,
                "206 Partial Content",
                &[
                    ("ETag", "\"v1\"".into()),
                    (&"Content-Length", remaining.len().to_string()),
                    (
                        &"Content-Range",
                        format!(
                            "bytes {offset}-{}/{}",
                            payload_for_server.len() - 1,
                            payload_for_server.len() + 1
                        ),
                    ),
                ],
                &[remaining],
                Duration::ZERO,
            );
        } else {
            let chunks = payload_for_server.chunks(1_024).collect::<Vec<_>>();
            write_response(
                &mut stream,
                "200 OK",
                &[("ETag", "\"v1\"".into()), ("Content-Length", payload_for_server.len().to_string())],
                &chunks,
                Duration::from_millis(8),
            );
        }
    });
    let directory = tempfile::tempdir().unwrap();
    let (manager, repo, _notifier, asset_id) = manager_fixture(
        &server.url("/total-mismatch"),
        directory.path(),
        Arc::new(StepClock::new(0, 250)),
    )
    .await;
    let task = manager.create(&asset_id, "original").await.unwrap();
    wait_for_temp_len(&task.temporary_path, 2 * 1_024).await;
    manager.pause(&task.id).await.unwrap();
    let original_part = fs::read(&task.temporary_path).unwrap();

    manager.resume(&task.id).await.unwrap();
    let failed = wait_for_status(&repo, &task.id, DownloadStatus::Failed).await;

    assert_eq!(failed.error_code.as_deref(), Some("content_range_mismatch"));
    assert_eq!(fs::read(&task.temporary_path).unwrap(), original_part);
    assert!(!Path::new(&task.destination_path).exists());
}

#[tokio::test]
async fn failure_on_tampered_temporary_length_happens_before_second_http_request() {
    let payload = Arc::new(vec![0x19; 18 * 1_024]);
    let requests = Arc::new(AtomicUsize::new(0));
    let payload_for_server = payload.clone();
    let requests_for_server = requests.clone();
    let server = LocalHttpServer::start(move |_request, mut stream| {
        requests_for_server.fetch_add(1, Ordering::SeqCst);
        let chunks = payload_for_server.chunks(1_024).collect::<Vec<_>>();
        write_response(
            &mut stream,
            "200 OK",
            &[(&"Content-Length", payload_for_server.len().to_string())],
            &chunks,
            Duration::from_millis(8),
        );
    });
    let directory = tempfile::tempdir().unwrap();
    let (manager, repo, _notifier, asset_id) = manager_fixture(
        &server.url("/tampered"),
        directory.path(),
        Arc::new(StepClock::new(0, 250)),
    )
    .await;
    let task = manager.create(&asset_id, "original").await.unwrap();
    wait_for_temp_len(&task.temporary_path, 2 * 1_024).await;
    manager.pause(&task.id).await.unwrap();
    let mut part = std::fs::OpenOptions::new()
        .append(true)
        .open(&task.temporary_path)
        .unwrap();
    part.write_all(b"tamper").unwrap();
    drop(part);

    manager.resume(&task.id).await.unwrap();
    let failed = wait_for_status(&repo, &task.id, DownloadStatus::Failed).await;

    assert_eq!(
        failed.error_code.as_deref(),
        Some("temporary_length_mismatch")
    );
    assert_eq!(requests.load(Ordering::SeqCst), 1);
    assert!(Path::new(&task.temporary_path).exists());
    assert!(!Path::new(&task.destination_path).exists());
}

#[tokio::test]
async fn failure_on_http_status_removes_part_and_never_creates_final_file() {
    let server = LocalHttpServer::start(move |_request, mut stream| {
        write_response(
            &mut stream,
            "503 Service Unavailable",
            &[(&"Content-Length", "4".into())],
            &[b"down"],
            Duration::ZERO,
        );
    });
    let directory = tempfile::tempdir().unwrap();
    let (manager, repo, _notifier, asset_id) = manager_fixture(
        &server.url("/http-error"),
        directory.path(),
        Arc::new(StepClock::new(0, 250)),
    )
    .await;

    let task = manager.create(&asset_id, "original").await.unwrap();
    let failed = wait_for_status(&repo, &task.id, DownloadStatus::Failed).await;

    assert_eq!(failed.error_code.as_deref(), Some("http_error"));
    assert!(!Path::new(&task.temporary_path).exists());
    assert!(!Path::new(&task.destination_path).exists());
}

#[tokio::test]
async fn failure_on_network_disconnect_removes_part_and_records_network_code() {
    let server = LocalHttpServer::start(move |_request, _stream| {});
    let directory = tempfile::tempdir().unwrap();
    let (manager, repo, _notifier, asset_id) = manager_fixture(
        &server.url("/disconnect"),
        directory.path(),
        Arc::new(StepClock::new(0, 250)),
    )
    .await;

    let task = manager.create(&asset_id, "original").await.unwrap();
    let failed = wait_for_status(&repo, &task.id, DownloadStatus::Failed).await;

    assert_eq!(failed.error_code.as_deref(), Some("network_error"));
    assert!(!Path::new(&task.temporary_path).exists());
    assert!(!Path::new(&task.destination_path).exists());
}

#[tokio::test]
async fn failure_on_missing_part_during_resume_records_disk_error() {
    let payload = Arc::new(vec![0x66; 24 * 1_024]);
    let payload_for_server = payload.clone();
    let server = LocalHttpServer::start(move |_request, mut stream| {
        let chunks = payload_for_server.chunks(1_024).collect::<Vec<_>>();
        write_response(
            &mut stream,
            "200 OK",
            &[(&"Content-Length", payload_for_server.len().to_string())],
            &chunks,
            Duration::from_millis(8),
        );
    });
    let directory = tempfile::tempdir().unwrap();
    let (manager, repo, _notifier, asset_id) = manager_fixture(
        &server.url("/missing-part"),
        directory.path(),
        Arc::new(StepClock::new(0, 250)),
    )
    .await;
    let task = manager.create(&asset_id, "original").await.unwrap();
    wait_for_temp_len(&task.temporary_path, 2 * 1_024).await;
    manager.pause(&task.id).await.unwrap();
    fs::remove_file(&task.temporary_path).unwrap();

    manager.resume(&task.id).await.unwrap();
    let failed = wait_for_status(&repo, &task.id, DownloadStatus::Failed).await;

    assert_eq!(failed.error_code.as_deref(), Some("disk_error"));
    assert!(!Path::new(&task.destination_path).exists());
}

#[tokio::test]
async fn failure_on_final_name_race_is_no_clobber_and_keeps_external_file() {
    let payload = Arc::new(vec![0x44; 32 * 1_024]);
    let payload_for_server = payload.clone();
    let server = LocalHttpServer::start(move |_request, mut stream| {
        let chunks = payload_for_server.chunks(1_024).collect::<Vec<_>>();
        write_response(
            &mut stream,
            "200 OK",
            &[(&"Content-Length", payload_for_server.len().to_string())],
            &chunks,
            Duration::from_millis(8),
        );
    });
    let directory = tempfile::tempdir().unwrap();
    let (manager, repo, _notifier, asset_id) = manager_fixture(
        &server.url("/name-race"),
        directory.path(),
        Arc::new(StepClock::new(0, 250)),
    )
    .await;
    let task = manager.create(&asset_id, "original").await.unwrap();
    wait_for_temp_len(&task.temporary_path, 2 * 1_024).await;
    fs::write(&task.destination_path, b"external winner").unwrap();

    let failed = wait_for_status(&repo, &task.id, DownloadStatus::Failed).await;

    assert_eq!(failed.error_code.as_deref(), Some("destination_exists"));
    assert_eq!(
        fs::read(&task.destination_path).unwrap(),
        b"external winner"
    );
    assert!(Path::new(&task.temporary_path).is_file());
}

#[tokio::test]
async fn resume_ignored_range_clears_stale_total_when_new_response_has_no_content_length() {
    let payload = Arc::new(vec![0x71; 16 * 1_024]);
    let payload_for_server = payload.clone();
    let server = LocalHttpServer::start(move |request, mut stream| {
        let chunks = payload_for_server.chunks(1_024).collect::<Vec<_>>();
        let headers = if request.headers.contains_key("range") {
            Vec::new()
        } else {
            vec![("ETag", "\"v1\"".into()), ("Content-Length", payload_for_server.len().to_string())]
        };
        write_response(
            &mut stream,
            "200 OK",
            &headers,
            &chunks,
            if request.headers.contains_key("range") {
                Duration::ZERO
            } else {
                Duration::from_millis(8)
            },
        );
    });
    let directory = tempfile::tempdir().unwrap();
    let (manager, repo, _notifier, asset_id) = manager_fixture(
        &server.url("/ignored-unknown"),
        directory.path(),
        Arc::new(StepClock::new(0, 250)),
    )
    .await;
    let task = manager.create(&asset_id, "original").await.unwrap();
    wait_for_temp_len(&task.temporary_path, 2 * 1_024).await;
    manager.pause(&task.id).await.unwrap();

    manager.resume(&task.id).await.unwrap();
    let completed = wait_for_status(&repo, &task.id, DownloadStatus::Completed).await;

    assert_eq!(completed.total_bytes, None);
    assert_eq!(completed.bytes_written, payload.len() as u64);
    assert_eq!(fs::read(&completed.destination_path).unwrap(), *payload);
}

#[tokio::test]
async fn retry_of_failed_task_creates_new_id_and_re_resolves_current_snapshot() {
    let server = LocalHttpServer::start(move |request, mut stream| {
        if request.path == "/first" {
            write_response(
                &mut stream,
                "502 Bad Gateway",
                &[(&"Content-Length", "3".into())],
                &[b"bad"],
                Duration::ZERO,
            );
        } else {
            write_response(
                &mut stream,
                "200 OK",
                &[(&"Content-Length", "9".into())],
                &[b"recovered"],
                Duration::ZERO,
            );
        }
    });
    let directory = tempfile::tempdir().unwrap();
    let (manager, repo, _notifier, asset_id) = manager_fixture(
        &server.url("/first"),
        directory.path(),
        Arc::new(StepClock::new(0, 250)),
    )
    .await;
    let original = manager.create(&asset_id, "original").await.unwrap();
    let failed = wait_for_status(&repo, &original.id, DownloadStatus::Failed).await;
    update_manager_release_url(&repo, &server.url("/retry"), "{}").await;

    let retried = manager.retry(&original.id).await.unwrap();

    assert_ne!(retried.id, original.id);
    assert_eq!(retried.status, DownloadStatus::Queued);
    assert_eq!(retried.resolved_url, server.url("/retry"));
    let completed = wait_for_status(&repo, &retried.id, DownloadStatus::Completed).await;
    assert_eq!(fs::read(completed.destination_path).unwrap(), b"recovered");
    let old: DownloadTaskView = repo.get_download_task(&original.id).await.unwrap().into();
    assert_eq!(old.status, DownloadStatus::Failed);
    assert_eq!(old.error_code, failed.error_code);
}

#[tokio::test]
async fn retry_accepts_canceled_and_interrupted_without_mutating_old_records() {
    let payload = Arc::new(vec![0x52; 12 * 1_024]);
    let payload_for_server = payload.clone();
    let server = LocalHttpServer::start(move |_request, mut stream| {
        let chunks = payload_for_server.chunks(1_024).collect::<Vec<_>>();
        write_response(
            &mut stream,
            "200 OK",
            &[(&"Content-Length", payload_for_server.len().to_string())],
            &chunks,
            Duration::from_millis(5),
        );
    });
    let directory = tempfile::tempdir().unwrap();
    let (manager, repo, _notifier, asset_id) = manager_fixture(
        &server.url("/retryable"),
        directory.path(),
        Arc::new(StepClock::new(0, 250)),
    )
    .await;

    let canceled = manager.create(&asset_id, "original").await.unwrap();
    wait_for_temp_len(&canceled.temporary_path, 1_024).await;
    manager.cancel(&canceled.id).await.unwrap();
    let canceled_retry = manager.retry(&canceled.id).await.unwrap();
    wait_for_status(&repo, &canceled_retry.id, DownloadStatus::Completed).await;

    let interrupted = create_download_task(&repo, &asset_id, "original")
        .await
        .unwrap();
    repo.interrupt_active_downloads().await.unwrap();
    let interrupted_retry = manager.retry(&interrupted.id).await.unwrap();
    wait_for_status(&repo, &interrupted_retry.id, DownloadStatus::Completed).await;

    assert_ne!(canceled_retry.id, canceled.id);
    assert_ne!(interrupted_retry.id, interrupted.id);
    assert_eq!(
        repo.get_download_task(&canceled.id).await.unwrap().status,
        DownloadStatus::Canceled
    );
    assert_eq!(
        repo.get_download_task(&interrupted.id)
            .await
            .unwrap()
            .status,
        DownloadStatus::Interrupted
    );
}

#[tokio::test]
async fn invalid_terminal_operations_return_stable_code_without_overwriting_completion() {
    let server = LocalHttpServer::start(move |_request, mut stream| {
        write_response(
            &mut stream,
            "200 OK",
            &[(&"Content-Length", "4".into())],
            &[b"done"],
            Duration::ZERO,
        );
    });
    let directory = tempfile::tempdir().unwrap();
    let (manager, repo, _notifier, asset_id) = manager_fixture(
        &server.url("/terminal"),
        directory.path(),
        Arc::new(StepClock::new(0, 250)),
    )
    .await;
    let task = manager.create(&asset_id, "original").await.unwrap();
    let completed = wait_for_status(&repo, &task.id, DownloadStatus::Completed).await;

    let errors: Vec<DownloadManagerError> = vec![
        manager.pause(&task.id).await.unwrap_err(),
        manager.resume(&task.id).await.unwrap_err(),
        manager.cancel(&task.id).await.unwrap_err(),
        manager.retry(&task.id).await.unwrap_err(),
    ];

    assert!(errors
        .iter()
        .all(|error| error.code() == "invalid_download_state"));
    let after: DownloadTaskView = repo.get_download_task(&task.id).await.unwrap().into();
    assert_eq!(after, completed);
    assert_eq!(fs::read(after.destination_path).unwrap(), b"done");
}

#[tokio::test]
async fn recovery_interrupts_active_tasks_and_deletes_only_their_recorded_parts() {
    let server = LocalHttpServer::start(move |_request, mut stream| {
        write_response(
            &mut stream,
            "200 OK",
            &[(&"Content-Length", "4".into())],
            &[b"data"],
            Duration::ZERO,
        );
    });
    let directory = tempfile::tempdir().unwrap();
    let (manager, repo, notifier, asset_id) = manager_fixture(
        &server.url("/recovery"),
        directory.path(),
        Arc::new(StepClock::new(0, 250)),
    )
    .await;
    let queued = create_download_task(&repo, &asset_id, "original")
        .await
        .unwrap();
    fs::write(&queued.temporary_path, b"queued").unwrap();
    let downloading = create_download_task(&repo, &asset_id, "original")
        .await
        .unwrap();
    fs::write(&downloading.temporary_path, b"down").unwrap();
    repo.mark_download_started(&downloading.id, Some(4))
        .await
        .unwrap();
    repo.update_download_progress(&downloading.id, 4, Some(4))
        .await
        .unwrap();
    let paused = create_download_task(&repo, &asset_id, "original")
        .await
        .unwrap();
    fs::write(&paused.temporary_path, b"pause").unwrap();
    repo.mark_download_started(&paused.id, Some(5))
        .await
        .unwrap();
    repo.update_download_progress(&paused.id, 5, Some(5))
        .await
        .unwrap();
    repo.update_download_status(&paused.id, DownloadStatus::Paused, None)
        .await
        .unwrap();
    let completed = create_download_task(&repo, &asset_id, "original")
        .await
        .unwrap();
    fs::write(&completed.temporary_path, b"done").unwrap();
    repo.mark_download_started(&completed.id, Some(4))
        .await
        .unwrap();
    repo.update_download_progress(&completed.id, 4, Some(4))
        .await
        .unwrap();
    fs::rename(&completed.temporary_path, &completed.destination_path).unwrap();
    let completed = repo
        .update_download_status(&completed.id, DownloadStatus::Completed, None)
        .await
        .unwrap();
    let unrelated = directory.path().join("unrelated.part");
    fs::write(&unrelated, b"keep").unwrap();

    let interrupted = manager.recover_interrupted().await.unwrap();

    assert_eq!(
        interrupted
            .iter()
            .map(|task| task.id.as_str())
            .collect::<HashSet<_>>(),
        HashSet::from([
            queued.id.as_str(),
            downloading.id.as_str(),
            paused.id.as_str()
        ])
    );
    for task in [&queued, &downloading, &paused] {
        let stored = repo.get_download_task(&task.id).await.unwrap();
        assert_eq!(stored.status, DownloadStatus::Interrupted);
        assert!(!Path::new(&task.temporary_path).exists());
        assert!(!manager.has_control(&task.id).await);
        assert_eq!(
            notifier.statuses(&task.id),
            vec![DownloadStatus::Interrupted]
        );
    }
    let stored_completed: DownloadTaskView =
        repo.get_download_task(&completed.id).await.unwrap().into();
    assert_eq!(stored_completed, completed);
    assert_eq!(fs::read(completed.destination_path).unwrap(), b"done");
    assert_eq!(fs::read(unrelated).unwrap(), b"keep");
}

#[tokio::test]
async fn concurrent_cancel_cannot_be_overwritten_by_pause() {
    let payload = Arc::new(vec![0x38; 32 * 1_024]);
    let payload_for_server = payload.clone();
    let server = LocalHttpServer::start(move |_request, mut stream| {
        let chunks = payload_for_server.chunks(1_024).collect::<Vec<_>>();
        write_response(
            &mut stream,
            "200 OK",
            &[(&"Content-Length", payload_for_server.len().to_string())],
            &chunks,
            Duration::from_millis(10),
        );
    });
    let directory = tempfile::tempdir().unwrap();
    let (manager, repo, _notifier, asset_id) = manager_fixture(
        &server.url("/cancel-priority"),
        directory.path(),
        Arc::new(StepClock::new(0, 250)),
    )
    .await;
    let task = manager.create(&asset_id, "original").await.unwrap();
    wait_for_temp_len(&task.temporary_path, 2 * 1_024).await;

    let (cancel_result, pause_result) =
        tokio::join!(manager.cancel(&task.id), manager.pause(&task.id));
    let canceled = cancel_result.unwrap();

    assert_eq!(canceled.status, DownloadStatus::Canceled);
    match pause_result {
        Ok(paused) => assert_eq!(paused.status, DownloadStatus::Paused),
        Err(error) => assert_eq!(error.code(), "invalid_download_state"),
    }
    assert_eq!(
        repo.get_download_task(&task.id).await.unwrap().status,
        DownloadStatus::Canceled
    );
    assert!(!Path::new(&task.temporary_path).exists());
}

#[tokio::test]
async fn cancel_cleanup_failure_transitions_paused_task_to_failed() {
    let payload = Arc::new(vec![0x48; 24 * 1_024]);
    let payload_for_server = payload.clone();
    let server = LocalHttpServer::start(move |_request, mut stream| {
        let chunks = payload_for_server.chunks(1_024).collect::<Vec<_>>();
        write_response(
            &mut stream,
            "200 OK",
            &[(&"Content-Length", payload_for_server.len().to_string())],
            &chunks,
            Duration::from_millis(8),
        );
    });
    let directory = tempfile::tempdir().unwrap();
    let (manager, repo, notifier, asset_id) = manager_fixture(
        &server.url("/cancel-cleanup-error"),
        directory.path(),
        Arc::new(StepClock::new(0, 250)),
    )
    .await;
    let task = manager.create(&asset_id, "original").await.unwrap();
    wait_for_temp_len(&task.temporary_path, 2 * 1_024).await;
    manager.pause(&task.id).await.unwrap();
    fs::remove_file(&task.temporary_path).unwrap();
    fs::create_dir(&task.temporary_path).unwrap();

    let cancel_error = manager.cancel(&task.id).await.unwrap_err();
    let failed = wait_for_status(&repo, &task.id, DownloadStatus::Failed).await;

    assert_eq!(cancel_error.code(), "invalid_download_state");
    assert_eq!(failed.error_code.as_deref(), Some("disk_error"));
    assert_eq!(
        notifier.statuses(&task.id).last(),
        Some(&DownloadStatus::Failed)
    );
    assert!(Path::new(&task.temporary_path).is_dir());
    assert!(!Path::new(&task.destination_path).exists());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn completed_db_transition_failure_removes_the_persisted_final_file() {
    let payload = Arc::new(vec![0x58; 8 * 1_024]);
    let payload_for_server = payload.clone();
    let server = LocalHttpServer::start(move |_request, mut stream| {
        write_response(
            &mut stream,
            "200 OK",
            &[(&"Content-Length", payload_for_server.len().to_string())],
            &[payload_for_server.as_slice()],
            Duration::ZERO,
        );
    });
    let directory = tempfile::tempdir().unwrap();
    let (_unused, repo, _notifier, asset_id) = manager_fixture(
        &server.url("/completion-db-race"),
        directory.path(),
        Arc::new(StepClock::new(0, 250)),
    )
    .await;
    let settings = repo.get_settings().await.unwrap();
    let notifier = Arc::new(FinalProgressBarrierNotifier::default());
    let manager = DownloadManager::new(
        repo.clone(),
        Arc::new(RwLock::new(NetworkClients::build(&settings).unwrap())),
        notifier.clone(),
        Arc::new(StepClock::new(0, 250)),
        Some(directory.path().to_path_buf()),
    );
    let task = manager.create(&asset_id, "original").await.unwrap();
    notifier.wait_until_blocked().await;
    repo.update_download_status(&task.id, DownloadStatus::Paused, None)
        .await
        .unwrap();
    notifier.release();

    let failed = wait_for_status(&repo, &task.id, DownloadStatus::Failed).await;

    assert_eq!(failed.error_code.as_deref(), Some("repository_error"));
    assert!(!Path::new(&task.destination_path).exists());
    assert!(!Path::new(&task.temporary_path).exists());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn completed_db_transition_failure_removes_the_moved_fallback_file() {
    let payload = Arc::new(vec![0x59; 8 * 1_024]);
    let payload_for_server = payload.clone();
    let server = LocalHttpServer::start(move |_request, mut stream| {
        write_response(
            &mut stream,
            "200 OK",
            &[("Content-Length", payload_for_server.len().to_string())],
            &[payload_for_server.as_slice()],
            Duration::ZERO,
        );
    });
    let directory = tempfile::tempdir().unwrap();
    let (_unused, repo, _notifier, asset_id) = manager_fixture(
        &server.url("/completion-move-db-race"),
        directory.path(),
        Arc::new(StepClock::new(0, 250)),
    )
    .await;
    let settings = repo.get_settings().await.unwrap();
    let notifier = Arc::new(FinalProgressBarrierNotifier::default());
    let file_ops = Arc::new(FaultingFileOps::default());
    file_ops.reject_hard_links();
    let manager = DownloadManager::new_with_file_ops(
        repo.clone(),
        Arc::new(RwLock::new(NetworkClients::build(&settings).unwrap())),
        notifier.clone(),
        Arc::new(StepClock::new(0, 250)),
        Some(directory.path().to_path_buf()),
        file_ops,
    );
    let task = manager.create(&asset_id, "original").await.unwrap();
    notifier.wait_until_blocked().await;
    repo.update_download_status(&task.id, DownloadStatus::Paused, None)
        .await
        .unwrap();
    notifier.release();

    let failed = wait_for_status(&repo, &task.id, DownloadStatus::Failed).await;

    assert_eq!(failed.error_code.as_deref(), Some("repository_error"));
    assert!(!Path::new(&task.destination_path).exists());
    assert!(!Path::new(&task.temporary_path).exists());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn completion_cleanup_obligation_survives_double_rollback_failure_and_recovery() {
    let payload = Arc::new(vec![0x68; 8 * 1_024]);
    let payload_for_server = payload.clone();
    let server = LocalHttpServer::start(move |_request, mut stream| {
        write_response(
            &mut stream,
            "200 OK",
            &[("Content-Length", payload_for_server.len().to_string())],
            &[payload_for_server.as_slice()],
            Duration::ZERO,
        );
    });
    let directory = tempfile::tempdir().unwrap();
    let (_unused, repo, _notifier, asset_id) = manager_fixture(
        &server.url("/cleanup-obligation"),
        directory.path(),
        Arc::new(StepClock::new(0, 250)),
    )
    .await;
    let settings = repo.get_settings().await.unwrap();
    let notifier = Arc::new(FinalProgressBarrierNotifier::default());
    let file_ops = Arc::new(FaultingFileOps::default());
    let manager = DownloadManager::new_with_file_ops(
        repo.clone(),
        Arc::new(RwLock::new(NetworkClients::build(&settings).unwrap())),
        notifier.clone(),
        Arc::new(StepClock::new(0, 250)),
        Some(directory.path().to_path_buf()),
        file_ops.clone(),
    );
    let task = manager.create(&asset_id, "original").await.unwrap();
    notifier.wait_until_blocked().await;
    file_ops.fail_rollback_for(PathBuf::from(&task.destination_path));
    repo.update_download_status(&task.id, DownloadStatus::Paused, None)
        .await
        .unwrap();
    notifier.release();

    let pending = wait_for_status(&repo, &task.id, DownloadStatus::Failed).await;
    wait_for_control_removal(&manager, &task.id).await;
    let marker = cleanup_linked_marker_for_test(&task.temporary_path);
    assert_eq!(pending.error_code.as_deref(), Some("cleanup_required"));
    assert!(notifier.cleanup_obligation.load(Ordering::SeqCst));
    assert!(Path::new(&task.destination_path).is_file());
    assert!(Path::new(&task.temporary_path).is_file());
    assert!(marker.is_file());
    assert_eq!(
        manager.retry(&task.id).await.unwrap_err().code(),
        "download_cleanup_required"
    );

    let recovering = DownloadManager::new_with_file_ops(
        repo.clone(),
        Arc::new(RwLock::new(NetworkClients::build(&settings).unwrap())),
        notifier,
        Arc::new(StepClock::new(0, 250)),
        Some(directory.path().to_path_buf()),
        file_ops.clone(),
    );
    assert!(matches!(recovering.recover_interrupted().await, Err(DownloadManagerError::RecoveryCleanup(_))));
    assert!(Path::new(&task.destination_path).is_file());
    assert!(marker.is_file());
    assert_eq!(
        recovering.retry(&task.id).await.unwrap_err().code(),
        "download_cleanup_required"
    );

    file_ops.allow_rollback();
    let recovered = recovering.recover_interrupted().await.unwrap();
    assert_eq!(
        recovered
            .iter()
            .map(|task| task.id.as_str())
            .collect::<Vec<_>>(),
        vec![task.id.as_str()]
    );
    assert!(!Path::new(&task.destination_path).exists());
    assert!(!Path::new(&task.temporary_path).exists());
    assert!(!marker.exists());

    let retried = recovering.retry(&task.id).await.unwrap();
    let completed = wait_for_status(&repo, &retried.id, DownloadStatus::Completed).await;
    wait_for_control_removal(&recovering, &retried.id).await;
    assert_eq!(fs::read(&completed.destination_path).unwrap(), *payload);
    assert_no_cleanup_markers_for_test(&completed.temporary_path);
}

#[tokio::test]
async fn prepared_cleanup_without_part_never_deletes_an_external_destination() {
    let server = LocalHttpServer::start(move |_request, mut stream| {
        write_response(
            &mut stream,
            "200 OK",
            &[("Content-Length", "4".into())],
            &[b"data"],
            Duration::ZERO,
        );
    });
    let directory = tempfile::tempdir().unwrap();
    let (manager, repo, _notifier, asset_id) = manager_fixture(
        &server.url("/prepared-external"),
        directory.path(),
        Arc::new(StepClock::new(0, 250)),
    )
    .await;
    let task = create_download_task(&repo, &asset_id, "original")
        .await
        .unwrap();
    fs::remove_file(&task.temporary_path).unwrap();
    fs::write(&task.destination_path, b"external winner").unwrap();
    let marker = cleanup_marker_for_test(&task.temporary_path);
    fs::write(&marker, b"").unwrap();

    assert!(manager.recover_interrupted().await.is_err());
    assert_eq!(
        fs::read(&task.destination_path).unwrap(),
        b"external winner"
    );
    assert!(!Path::new(&task.temporary_path).exists());
    assert!(marker.is_file());
    assert_eq!(
        manager.retry(&task.id).await.unwrap_err().code(),
        "download_cleanup_required"
    );
}

#[tokio::test]
async fn prepared_and_linked_crash_points_recover_owned_hard_links() {
    let server = LocalHttpServer::start(move |_request, mut stream| {
        write_response(
            &mut stream,
            "200 OK",
            &[("Content-Length", "4".into())],
            &[b"data"],
            Duration::ZERO,
        );
    });
    let directory = tempfile::tempdir().unwrap();
    let (manager, repo, _notifier, asset_id) = manager_fixture(
        &server.url("/linked-recovery"),
        directory.path(),
        Arc::new(StepClock::new(0, 250)),
    )
    .await;

    for suffix in [".octopus-cleanup", ".octopus-cleanup-linked"] {
        let task = create_download_task(&repo, &asset_id, "original")
            .await
            .unwrap();
        fs::write(&task.temporary_path, b"owned payload").unwrap();
        fs::hard_link(&task.temporary_path, &task.destination_path).unwrap();
        let marker = PathBuf::from(format!("{}{suffix}", task.temporary_path));
        fs::write(&marker, b"").unwrap();

        let recovered = manager.recover_interrupted().await.unwrap();

        assert!(recovered.iter().any(|view| view.id == task.id));
        assert!(!Path::new(&task.destination_path).exists());
        assert!(!Path::new(&task.temporary_path).exists());
        assert!(!marker.exists());
    }

    let rollback = create_download_task(&repo, &asset_id, "original")
        .await
        .unwrap();
    fs::write(&rollback.temporary_path, b"rollback payload").unwrap();
    let rollback_marker = PathBuf::from(format!(
        "{}.octopus-cleanup-rollback",
        rollback.temporary_path
    ));
    fs::write(&rollback_marker, b"").unwrap();

    manager.recover_interrupted().await.unwrap();

    assert!(!Path::new(&rollback.destination_path).exists());
    assert!(!Path::new(&rollback.temporary_path).exists());
    assert!(!rollback_marker.exists());
}

#[tokio::test]
async fn completed_crash_phase_keeps_destination_and_retires_part() {
    let server = LocalHttpServer::start(move |_request, mut stream| {
        write_response(
            &mut stream,
            "200 OK",
            &[("Content-Length", "4".into())],
            &[b"data"],
            Duration::ZERO,
        );
    });
    let directory = tempfile::tempdir().unwrap();
    let (manager, repo, _notifier, asset_id) = manager_fixture(
        &server.url("/completed-phase"),
        directory.path(),
        Arc::new(StepClock::new(0, 250)),
    )
    .await;
    for suffix in [".octopus-cleanup-linked", ".octopus-cleanup-completed"] {
        let task = create_download_task(&repo, &asset_id, "original")
            .await
            .unwrap();
        fs::write(&task.temporary_path, b"completed payload").unwrap();
        fs::hard_link(&task.temporary_path, &task.destination_path).unwrap();
        repo.mark_download_started(&task.id, None).await.unwrap();
        repo.update_download_status(&task.id, DownloadStatus::Completed, None)
            .await
            .unwrap();
        let marker = PathBuf::from(format!("{}{suffix}", task.temporary_path));
        fs::write(&marker, b"").unwrap();

        manager.recover_interrupted().await.unwrap();

        assert_eq!(
            fs::read(&task.destination_path).unwrap(),
            b"completed payload"
        );
        assert!(!Path::new(&task.temporary_path).exists());
        assert!(!marker.exists());
    }

    let quarantined = create_download_task(&repo, &asset_id, "original")
        .await
        .unwrap();
    fs::write(&quarantined.temporary_path, b"completed quarantine").unwrap();
    fs::hard_link(&quarantined.temporary_path, &quarantined.destination_path).unwrap();
    repo.mark_download_started(&quarantined.id, None)
        .await
        .unwrap();
    repo.update_download_status(&quarantined.id, DownloadStatus::Completed, None)
        .await
        .unwrap();
    let quarantine = cleanup_quarantine_for_test(&quarantined.temporary_path);
    fs::rename(&quarantined.destination_path, &quarantine).unwrap();
    let marker = PathBuf::from(format!(
        "{}.octopus-cleanup-quarantined",
        quarantined.temporary_path
    ));
    fs::write(&marker, b"").unwrap();

    manager.recover_interrupted().await.unwrap();

    assert_eq!(
        fs::read(&quarantined.destination_path).unwrap(),
        b"completed quarantine"
    );
    assert!(!Path::new(&quarantined.temporary_path).exists());
    assert!(!quarantine.exists());
    assert!(!marker.exists());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn rollback_operates_on_quarantine_after_external_replaces_final_name() {
    let payload = Arc::new(vec![0x79; 8 * 1_024]);
    let payload_for_server = payload.clone();
    let server = LocalHttpServer::start(move |_request, mut stream| {
        write_response(
            &mut stream,
            "200 OK",
            &[("Content-Length", payload_for_server.len().to_string())],
            &[payload_for_server.as_slice()],
            Duration::ZERO,
        );
    });
    let directory = tempfile::tempdir().unwrap();
    let (_unused, repo, _notifier, asset_id) = manager_fixture(
        &server.url("/quarantine-race"),
        directory.path(),
        Arc::new(StepClock::new(0, 250)),
    )
    .await;
    let settings = repo.get_settings().await.unwrap();
    let notifier = Arc::new(FinalProgressBarrierNotifier::default());
    let file_ops = Arc::new(FaultingFileOps::default());
    let manager = DownloadManager::new_with_file_ops(
        repo.clone(),
        Arc::new(RwLock::new(NetworkClients::build(&settings).unwrap())),
        notifier.clone(),
        Arc::new(StepClock::new(0, 250)),
        Some(directory.path().to_path_buf()),
        file_ops.clone(),
    );
    let task = manager.create(&asset_id, "original").await.unwrap();
    notifier.wait_until_blocked().await;
    file_ops.replace_final_during_rollback(
        PathBuf::from(&task.destination_path),
        b"external replacement".to_vec(),
    );
    repo.update_download_status(&task.id, DownloadStatus::Paused, None)
        .await
        .unwrap();
    notifier.release();

    let failed = wait_for_status(&repo, &task.id, DownloadStatus::Failed).await;
    wait_for_control_removal(&manager, &task.id).await;

    assert_eq!(failed.error_code.as_deref(), Some("repository_error"));
    assert_eq!(
        fs::read(&task.destination_path).unwrap(),
        b"external replacement"
    );
    assert!(!Path::new(&task.temporary_path).exists());
    assert!(!cleanup_quarantine_for_test(&task.temporary_path).exists());
    assert_no_cleanup_markers_for_test(&task.temporary_path);
}

#[tokio::test]
async fn startup_recovery_operates_on_quarantine_after_external_replaces_final_name() {
    let server = LocalHttpServer::start(move |_request, mut stream| {
        write_response(
            &mut stream,
            "200 OK",
            &[("Content-Length", "4".into())],
            &[b"data"],
            Duration::ZERO,
        );
    });
    let directory = tempfile::tempdir().unwrap();
    let (_unused, repo, _notifier, asset_id) = manager_fixture(
        &server.url("/startup-quarantine-race"),
        directory.path(),
        Arc::new(StepClock::new(0, 250)),
    )
    .await;
    let task = create_download_task(&repo, &asset_id, "original")
        .await
        .unwrap();
    fs::write(&task.temporary_path, b"owned payload").unwrap();
    fs::hard_link(&task.temporary_path, &task.destination_path).unwrap();
    let marker = cleanup_linked_marker_for_test(&task.temporary_path);
    fs::write(&marker, b"").unwrap();
    let settings = repo.get_settings().await.unwrap();
    let file_ops = Arc::new(FaultingFileOps::default());
    file_ops.replace_final_during_rollback(
        PathBuf::from(&task.destination_path),
        b"external replacement".to_vec(),
    );
    let manager = DownloadManager::new_with_file_ops(
        repo,
        Arc::new(RwLock::new(NetworkClients::build(&settings).unwrap())),
        Arc::new(RecordingNotifier::default()),
        Arc::new(StepClock::new(0, 250)),
        Some(directory.path().to_path_buf()),
        file_ops,
    );

    manager.recover_interrupted().await.unwrap();

    assert_eq!(
        fs::read(&task.destination_path).unwrap(),
        b"external replacement"
    );
    assert!(!Path::new(&task.temporary_path).exists());
    assert!(!cleanup_quarantine_for_test(&task.temporary_path).exists());
    assert_no_cleanup_markers_for_test(&task.temporary_path);
}

#[tokio::test]
async fn mismatched_quarantine_and_new_final_winner_are_both_preserved() {
    let server = LocalHttpServer::start(move |_request, mut stream| {
        write_response(
            &mut stream,
            "200 OK",
            &[("Content-Length", "4".into())],
            &[b"data"],
            Duration::ZERO,
        );
    });
    let directory = tempfile::tempdir().unwrap();
    let (_unused, repo, _notifier, asset_id) = manager_fixture(
        &server.url("/mismatched-quarantine"),
        directory.path(),
        Arc::new(StepClock::new(0, 250)),
    )
    .await;
    let task = create_download_task(&repo, &asset_id, "original")
        .await
        .unwrap();
    fs::write(&task.temporary_path, b"owned payload").unwrap();
    fs::write(&task.destination_path, b"external before quarantine").unwrap();
    let marker = cleanup_linked_marker_for_test(&task.temporary_path);
    fs::write(&marker, b"").unwrap();
    let settings = repo.get_settings().await.unwrap();
    let file_ops = Arc::new(FaultingFileOps::default());
    file_ops.replace_final_during_rollback(
        PathBuf::from(&task.destination_path),
        b"new external winner".to_vec(),
    );
    let manager = DownloadManager::new_with_file_ops(
        repo.clone(),
        Arc::new(RwLock::new(NetworkClients::build(&settings).unwrap())),
        Arc::new(RecordingNotifier::default()),
        Arc::new(StepClock::new(0, 250)),
        Some(directory.path().to_path_buf()),
        file_ops,
    );

    let error = manager.recover_interrupted().await.unwrap_err();

    assert!(error
        .to_string()
        .contains("could not be restored without clobbering"));
    assert_eq!(
        fs::read(&task.destination_path).unwrap(),
        b"new external winner"
    );
    assert_eq!(
        fs::read(cleanup_quarantine_for_test(&task.temporary_path)).unwrap(),
        b"external before quarantine"
    );
    assert_eq!(fs::read(&task.temporary_path).unwrap(), b"owned payload");
    assert!(PathBuf::from(format!(
        "{}.octopus-cleanup-quarantined",
        task.temporary_path
    ))
    .exists());
    assert_eq!(
        manager.retry(&task.id).await.unwrap_err().code(),
        "download_cleanup_required"
    );
}

#[tokio::test]
async fn linked_recovery_resumes_after_destination_was_quarantined_before_phase_change() {
    let server = LocalHttpServer::start(move |_request, mut stream| {
        write_response(
            &mut stream,
            "200 OK",
            &[("Content-Length", "4".into())],
            &[b"data"],
            Duration::ZERO,
        );
    });
    let directory = tempfile::tempdir().unwrap();
    let (manager, repo, _notifier, asset_id) = manager_fixture(
        &server.url("/quarantine-crash"),
        directory.path(),
        Arc::new(StepClock::new(0, 250)),
    )
    .await;
    let task = create_download_task(&repo, &asset_id, "original")
        .await
        .unwrap();
    fs::write(&task.temporary_path, b"owned payload").unwrap();
    fs::hard_link(&task.temporary_path, &task.destination_path).unwrap();
    let marker = cleanup_linked_marker_for_test(&task.temporary_path);
    fs::write(&marker, b"").unwrap();
    let quarantine = cleanup_quarantine_for_test(&task.temporary_path);
    fs::rename(&task.destination_path, &quarantine).unwrap();

    manager.recover_interrupted().await.unwrap();

    assert!(!Path::new(&task.destination_path).exists());
    assert!(!Path::new(&task.temporary_path).exists());
    assert!(!quarantine.exists());
    assert!(!marker.exists());
}

#[tokio::test]
async fn linked_recovery_never_overwrites_a_preexisting_quarantine() {
    let server = LocalHttpServer::start(move |_request, mut stream| {
        write_response(
            &mut stream,
            "200 OK",
            &[("Content-Length", "4".into())],
            &[b"data"],
            Duration::ZERO,
        );
    });
    let directory = tempfile::tempdir().unwrap();
    let (manager, repo, _notifier, asset_id) = manager_fixture(
        &server.url("/quarantine-exists"),
        directory.path(),
        Arc::new(StepClock::new(0, 250)),
    )
    .await;
    let task = create_download_task(&repo, &asset_id, "original")
        .await
        .unwrap();
    fs::write(&task.temporary_path, b"owned payload").unwrap();
    fs::hard_link(&task.temporary_path, &task.destination_path).unwrap();
    let marker = cleanup_linked_marker_for_test(&task.temporary_path);
    fs::write(&marker, b"").unwrap();
    let quarantine = cleanup_quarantine_for_test(&task.temporary_path);
    fs::write(&quarantine, b"external quarantine").unwrap();

    assert!(matches!(manager.recover_interrupted().await, Err(DownloadManagerError::RecoveryCleanup(_))));
    assert_eq!(manager.cancel(&task.id).await.unwrap_err().code(), "download_cleanup_required");
    assert_eq!(fs::read(&task.destination_path).unwrap(), b"owned payload");
    assert_eq!(fs::read(&task.temporary_path).unwrap(), b"owned payload");
    assert_eq!(fs::read(&quarantine).unwrap(), b"external quarantine");
    assert!(marker.exists());
    assert_eq!(
        manager.retry(&task.id).await.unwrap_err().code(),
        "download_cleanup_required"
    );
}

#[derive(Clone, Copy)]
enum ControlAction {
    Pause,
    Cancel,
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn pre_response_cancel_releases_connection_before_canceled_notification() {
    assert_control_releases_connection_before_notification(false, ControlAction::Cancel).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn streaming_cancel_releases_connection_before_canceled_notification() {
    assert_control_releases_connection_before_notification(true, ControlAction::Cancel).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn pre_response_pause_releases_connection_before_paused_notification() {
    assert_control_releases_connection_before_notification(false, ControlAction::Pause).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn streaming_pause_releases_connection_before_paused_notification() {
    assert_control_releases_connection_before_notification(true, ControlAction::Pause).await;
}

async fn assert_control_releases_connection_before_notification(
    send_response: bool,
    action: ControlAction,
) {
    let (started_tx, started_rx) = mpsc::channel();
    let (disconnected_tx, disconnected_rx) = mpsc::channel();
    let (probe_tx, probe_rx) = mpsc::channel();
    let probe_rx = StdMutex::new(Some(probe_rx));
    let disconnected = Arc::new(AtomicBool::new(false));
    let disconnected_for_server = disconnected.clone();
    let server = LocalHttpServer::start(move |_request, mut stream| {
        if send_response {
            stream
                .write_all(
                    b"HTTP/1.1 200 OK\r\nContent-Length: 1073741824\r\nConnection: close\r\n\r\n",
                )
                .unwrap();
            stream.write_all(&vec![0x7a; 1_024]).unwrap();
        } else {
            stream
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 1073741824\r\n")
                .unwrap();
        }
        stream.flush().unwrap();
        started_tx.send(()).unwrap();
        probe_rx
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .take()
            .expect("server probe must be released once")
            .recv()
            .unwrap();
        let block = [0x7a; 64 * 1_024];
        while stream.write_all(&block).is_ok() {}
        disconnected_for_server.store(true, Ordering::SeqCst);
        disconnected_tx.send(()).unwrap();
    });
    let directory = tempfile::tempdir().unwrap();
    let database = directory.path().join("control-order.sqlite");
    let file_repo = Repository::new_file(&database).await.unwrap();
    let (_unused, repo, _notifier, asset_id) = manager_fixture_with_repo(
        file_repo,
        &server.url(if send_response {
            "/stream-control"
        } else {
            "/connect-control"
        }),
        directory.path(),
        Arc::new(StepClock::new(0, 0)),
    )
    .await;
    let settings = repo.get_settings().await.unwrap();
    let expected = match action {
        ControlAction::Pause => DownloadStatus::Paused,
        ControlAction::Cancel => DownloadStatus::Canceled,
    };
    let (notified_tx, notified_rx) = mpsc::channel();
    let notifier = Arc::new(DisconnectBeforeStatusNotifier::new(
        disconnected,
        expected,
        notified_tx,
    ));
    let manager = DownloadManager::new(
        repo.clone(),
        Arc::new(RwLock::new(NetworkClients::build(&settings).unwrap())),
        notifier.clone(),
        Arc::new(StepClock::new(0, 0)),
        Some(directory.path().to_path_buf()),
    );
    let task = manager.create(&asset_id, "original").await.unwrap();
    wait_for_channel(started_rx, "server did not observe request").await;
    if send_response {
        wait_for_temp_len(&task.temporary_path, 1).await;
    }

    wait_for_status(&repo, &task.id, DownloadStatus::Downloading).await;
    let mut write_lock = SqliteConnection::connect(&format!("sqlite:{}", database.display()))
        .await
        .unwrap();
    sqlx::query("BEGIN IMMEDIATE")
        .execute(&mut write_lock)
        .await
        .unwrap();
    let control_manager = manager.clone();
    let task_id = task.id.clone();
    let control = tokio::spawn(async move {
        match action {
            ControlAction::Pause => control_manager.pause(&task_id).await,
            ControlAction::Cancel => control_manager.cancel(&task_id).await,
        }
    });
    probe_tx.send(()).unwrap();

    wait_for_channel(
        disconnected_rx,
        "client connection remained open while the terminal DB transition was locked",
    )
    .await;
    let locked_task: (String, Option<String>, Option<String>) =
        sqlx::query_as("SELECT status,error_code,error_message FROM download_tasks WHERE id=?")
            .bind(&task.id)
            .fetch_one(&mut write_lock)
            .await
            .unwrap();
    assert_eq!(
        locked_task.0, "downloading",
        "locked snapshot: {locked_task:?}"
    );
    sqlx::query("COMMIT")
        .execute(&mut write_lock)
        .await
        .unwrap();

    let controlled = control.await.unwrap().unwrap();
    wait_for_channel(notified_rx, "control notification was not emitted").await;
    assert_eq!(controlled.status, expected);
    assert!(notifier.notified_after_disconnect.load(Ordering::SeqCst));
    match action {
        ControlAction::Pause => assert!(Path::new(&task.temporary_path).is_file()),
        ControlAction::Cancel => assert!(!Path::new(&task.temporary_path).exists()),
    }
    assert!(!Path::new(&task.destination_path).exists());
}

#[tokio::test]
async fn recovery_database_failure_is_not_a_nonfatal_cleanup_error() {
    let root = tempfile::tempdir().unwrap();
    let database = root.path().join("recovery.sqlite");
    let (manager, repo, _, asset_id) = manager_fixture_with_repo(
        Repository::new_file(&database).await.unwrap(),
        "https://example.test/asset",
        root.path(),
        Arc::new(StepClock::new(0, 250)),
    ).await;
    let task = create_download_task(&repo, &asset_id, "original").await.unwrap();
    let mut connection = SqliteConnection::connect(&format!("sqlite:{}", database.display())).await.unwrap();
    sqlx::query("CREATE TRIGGER fail_recovery BEFORE UPDATE ON download_tasks BEGIN SELECT RAISE(ABORT, 'blocked'); END")
        .execute(&mut connection).await.unwrap();

    let error = manager.recover_interrupted().await.unwrap_err();
    assert!(matches!(error, DownloadManagerError::Repository(RepositoryError::Sqlx(_))));
    assert_eq!(repo.get_download_task(&task.id).await.unwrap().status, DownloadStatus::Queued);
    assert!(Path::new(&task.temporary_path).is_file());
}

#[tokio::test]
async fn recovery_retries_cleanup_for_an_already_interrupted_task() {
    let server = LocalHttpServer::start(move |_request, mut stream| {
        write_response(
            &mut stream,
            "200 OK",
            &[(&"Content-Length", "4".into())],
            &[b"data"],
            Duration::ZERO,
        );
    });
    let directory = tempfile::tempdir().unwrap();
    let (manager, repo, _notifier, asset_id) = manager_fixture(
        &server.url("/recovery-retry"),
        directory.path(),
        Arc::new(StepClock::new(0, 250)),
    )
    .await;
    let task = create_download_task(&repo, &asset_id, "original")
        .await
        .unwrap();
    fs::remove_file(&task.temporary_path).unwrap();
    fs::create_dir(&task.temporary_path).unwrap();

    let other = create_download_task(&repo, &asset_id, "original").await.unwrap();
    let error = manager.recover_interrupted().await.unwrap_err();
    assert_eq!(error.code(), "download_recovery_cleanup_failed");
    assert!(matches!(error, DownloadManagerError::RecoveryCleanup(_)));
    assert!(!Path::new(&other.temporary_path).exists());
    assert_eq!(manager.cancel(&task.id).await.unwrap_err().code(), "download_cleanup_required");
    assert_eq!(
        repo.get_download_task(&task.id).await.unwrap().status,
        DownloadStatus::Interrupted
    );
    fs::remove_dir(&task.temporary_path).unwrap();
    fs::write(&task.temporary_path, b"retry cleanup").unwrap();

    let retried = manager.recover_interrupted().await.unwrap();

    assert_eq!(
        retried
            .iter()
            .map(|task| task.id.as_str())
            .collect::<Vec<_>>(),
        vec![task.id.as_str()]
    );
    assert!(!Path::new(&task.temporary_path).exists());
}

#[derive(Default)]
struct FaultingFileOps {
    rollback_target: StdMutex<Option<PathBuf>>,
    fail_rollback: AtomicBool,
    reject_hard_links: AtomicBool,
    replacement: StdMutex<Option<(PathBuf, Vec<u8>)>>,
    replacement_after_rename: StdMutex<Option<Vec<u8>>>,
}

impl FaultingFileOps {
    fn fail_rollback_for(&self, path: PathBuf) {
        *self
            .rollback_target
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(path);
        self.fail_rollback.store(true, Ordering::SeqCst);
    }

    fn allow_rollback(&self) {
        self.fail_rollback.store(false, Ordering::SeqCst);
    }

    fn reject_hard_links(&self) {
        self.reject_hard_links.store(true, Ordering::SeqCst);
    }

    fn replace_final_during_rollback(&self, path: PathBuf, contents: Vec<u8>) {
        *self
            .replacement
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some((path, contents));
    }

    fn replace_destination_after_rename(&self, contents: Vec<u8>) {
        *self
            .replacement_after_rename
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(contents);
    }

    fn take_replacement(&self, path: &Path) -> Option<Vec<u8>> {
        let mut replacement = self
            .replacement
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if replacement
            .as_ref()
            .is_some_and(|(target, _)| target == path)
        {
            replacement.take().map(|(_, contents)| contents)
        } else {
            None
        }
    }

    fn take_replacement_after_rename(&self) -> Option<Vec<u8>> {
        self.replacement_after_rename
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .take()
    }

    fn rejects(&self, path: &Path) -> bool {
        self.fail_rollback.load(Ordering::SeqCst)
            && self
                .rollback_target
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .as_deref()
                == Some(path)
    }
}

#[async_trait]
impl DownloadFileOps for FaultingFileOps {
    async fn remove_file(&self, path: &Path) -> io::Result<()> {
        if let Some(replacement) = self.take_replacement(path) {
            tokio::fs::remove_file(path).await?;
            tokio::fs::write(path, replacement).await?;
            tokio::fs::remove_file(path).await
        } else if self.rejects(path) {
            Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "injected destination delete denial",
            ))
        } else {
            tokio::fs::remove_file(path).await
        }
    }

    async fn rename_noclobber(&self, from: &Path, to: &Path) -> io::Result<()> {
        if self.rejects(from) {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "injected destination quarantine denial",
            ));
        }
        tokio::fs::hard_link(from, to).await?;
        tokio::fs::remove_file(from).await?;
        if let Some(replacement) = self.take_replacement(from) {
            tokio::fs::write(from, replacement).await?;
        }
        if let Some(replacement) = self.take_replacement_after_rename() {
            tokio::fs::remove_file(to).await?;
            tokio::fs::write(to, replacement).await?;
        }
        Ok(())
    }

    async fn hard_link(&self, from: &Path, to: &Path) -> io::Result<()> {
        if self.reject_hard_links.load(Ordering::SeqCst) {
            return Err(io::Error::new(
                io::ErrorKind::Unsupported,
                "injected filesystem without hard-link support",
            ));
        }
        tokio::fs::hard_link(from, to).await
    }
}

struct DisconnectBeforeStatusNotifier {
    disconnected: Arc<AtomicBool>,
    expected: DownloadStatus,
    notified_tx: StdMutex<Option<mpsc::Sender<()>>>,
    notified_after_disconnect: AtomicBool,
}

impl DisconnectBeforeStatusNotifier {
    fn new(
        disconnected: Arc<AtomicBool>,
        expected: DownloadStatus,
        notified_tx: mpsc::Sender<()>,
    ) -> Self {
        Self {
            disconnected,
            expected,
            notified_tx: StdMutex::new(Some(notified_tx)),
            notified_after_disconnect: AtomicBool::new(false),
        }
    }
}

impl DownloadNotifier for DisconnectBeforeStatusNotifier {
    fn notify(&self, task: DownloadTaskView) {
        if task.status == self.expected {
            assert!(
                self.disconnected.load(Ordering::SeqCst),
                "control notification preceded client connection release"
            );
            self.notified_after_disconnect.store(true, Ordering::SeqCst);
            self.notified_tx
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .take()
                .expect("control notification must be emitted once")
                .send(())
                .unwrap();
        }
    }
}

async fn wait_for_channel(receiver: mpsc::Receiver<()>, message: &'static str) {
    tokio::task::spawn_blocking(move || {
        receiver
            .recv_timeout(Duration::from_secs(30))
            .unwrap_or_else(|_| panic!("{message}"));
    })
    .await
    .unwrap();
}

fn cleanup_marker_for_test(temporary_path: &str) -> PathBuf {
    PathBuf::from(format!("{temporary_path}.octopus-cleanup"))
}

fn cleanup_linked_marker_for_test(temporary_path: &str) -> PathBuf {
    PathBuf::from(format!("{temporary_path}.octopus-cleanup-linked"))
}

fn cleanup_quarantine_for_test(temporary_path: &str) -> PathBuf {
    PathBuf::from(format!("{temporary_path}.octopus-cleanup-quarantine"))
}

fn assert_no_cleanup_markers_for_test(temporary_path: &str) {
    for suffix in [
        ".octopus-cleanup",
        ".octopus-cleanup-linked",
        ".octopus-cleanup-quarantined",
        ".octopus-cleanup-rollback",
        ".octopus-cleanup-completed",
    ] {
        assert!(!PathBuf::from(format!("{temporary_path}{suffix}")).exists());
    }
}

#[derive(Default)]
struct FinalProgressBarrierNotifier {
    blocked: AtomicBool,
    blocked_notify: Notify,
    released: StdMutex<bool>,
    released_condvar: Condvar,
    cleanup_obligation: AtomicBool,
}

impl FinalProgressBarrierNotifier {
    async fn wait_until_blocked(&self) {
        tokio::time::timeout(Duration::from_secs(30), async {
            loop {
                let notified = self.blocked_notify.notified();
                if self.blocked.load(Ordering::SeqCst) {
                    return;
                }
                notified.await;
            }
        })
        .await
        .expect("final progress notifier was not reached");
    }

    fn release(&self) {
        *self
            .released
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = true;
        self.released_condvar.notify_all();
    }
}

impl DownloadNotifier for FinalProgressBarrierNotifier {
    fn notify(&self, task: DownloadTaskView) {
        if task.status == DownloadStatus::Downloading
            && task.total_bytes.is_some()
            && task.total_bytes == Some(task.bytes_written)
        {
            self.blocked.store(true, Ordering::SeqCst);
            self.blocked_notify.notify_waiters();
            let mut released = self
                .released
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            while !*released {
                released = self
                    .released_condvar
                    .wait(released)
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
            }
        }
        if task.error_code.as_deref() == Some("cleanup_required") {
            self.cleanup_obligation.store(true, Ordering::SeqCst);
        }
    }
}

#[derive(Default)]
struct RecordingNotifier {
    snapshots: StdMutex<Vec<DownloadTaskView>>,
}

impl RecordingNotifier {
    fn snapshots(&self) -> std::sync::MutexGuard<'_, Vec<DownloadTaskView>> {
        self.snapshots
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn statuses(&self, task_id: &str) -> Vec<DownloadStatus> {
        self.snapshots()
            .iter()
            .filter(|snapshot| snapshot.id == task_id)
            .map(|snapshot| snapshot.status)
            .collect()
    }

    fn downloading(&self, task_id: &str) -> Vec<DownloadTaskView> {
        self.snapshots()
            .iter()
            .filter(|snapshot| {
                snapshot.id == task_id && snapshot.status == DownloadStatus::Downloading
            })
            .cloned()
            .collect()
    }
}

impl DownloadNotifier for RecordingNotifier {
    fn notify(&self, task: DownloadTaskView) {
        self.snapshots().push(task);
    }
}

struct StepClock {
    milliseconds: AtomicU64,
    step: u64,
}

impl StepClock {
    fn new(milliseconds: u64, step: u64) -> Self {
        Self {
            milliseconds: AtomicU64::new(milliseconds),
            step,
        }
    }
}

impl Clock for StepClock {
    fn now(&self) -> Duration {
        Duration::from_millis(self.milliseconds.fetch_add(self.step, Ordering::SeqCst))
    }
}

async fn update_manager_release_url(repo: &Repository, download_url: &str, metadata: &str) {
    let project_id = repo
        .list_groups()
        .await
        .unwrap()
        .into_iter()
        .flat_map(|group| group.projects)
        .find(|project| project.repo == "octopus-manager")
        .unwrap()
        .id;
    let release = CanonicalRelease {
        source: SourceKind::Github,
        external_id: "manager-release".into(),
        tag_name: "v3.0.0".into(),
        title: Some("Manager release updated".into()),
        original_body: String::new(),
        published_at: Some("2026-07-13T00:00:00Z".into()),
        source_url: None,
        author_name: None,
        is_draft: false,
        is_prerelease: false,
        metadata_json: metadata.into(),
        assets: vec![CanonicalAsset {
            external_id: "manager-asset".into(),
            name: "manager.bin".into(),
            download_url: download_url.into(),
            content_type: Some("application/octet-stream".into()),
            size_bytes: None,
            download_count: Some(0),
        }],
    };
    repo.upsert_release_with_assets(&project_id, &release)
        .await
        .unwrap();
}

async fn manager_fixture(
    download_url: &str,
    directory: &Path,
    clock: Arc<dyn Clock>,
) -> (
    Arc<DownloadManager>,
    Repository,
    Arc<RecordingNotifier>,
    String,
) {
    manager_fixture_with_repo(
        Repository::new_in_memory().await.unwrap(),
        download_url,
        directory,
        clock,
    )
    .await
}

async fn manager_fixture_with_repo(
    repo: Repository,
    download_url: &str,
    directory: &Path,
    clock: Arc<dyn Clock>,
) -> (
    Arc<DownloadManager>,
    Repository,
    Arc<RecordingNotifier>,
    String,
) {
    let group = repo.ensure_default_group().await.unwrap();
    let project = repo
        .add_or_move_project(&group.id, SourceKind::Github, "octocat", "octopus-manager")
        .await
        .unwrap();
    let release = CanonicalRelease {
        source: SourceKind::Github,
        external_id: "manager-release".into(),
        tag_name: "v3.0.0".into(),
        title: Some("Manager release".into()),
        original_body: String::new(),
        published_at: Some("2026-07-13T00:00:00Z".into()),
        source_url: None,
        author_name: None,
        is_draft: false,
        is_prerelease: false,
        metadata_json: "{}".into(),
        assets: vec![CanonicalAsset {
            external_id: "manager-asset".into(),
            name: "manager.bin".into(),
            download_url: download_url.into(),
            content_type: Some("application/octet-stream".into()),
            size_bytes: None,
            download_count: Some(0),
        }],
    };
    let release_id = repo
        .upsert_release_with_assets(&project.id, &release)
        .await
        .unwrap();
    let mut settings = SettingsRecord::default();
    settings.download_directory = Some(directory.to_string_lossy().into_owned());
    repo.persist_settings(&settings).await.unwrap();
    let clients = NetworkClients::build(&settings).unwrap();
    let notifier = Arc::new(RecordingNotifier::default());
    let manager = DownloadManager::new(
        repo.clone(),
        Arc::new(RwLock::new(clients)),
        notifier.clone(),
        clock,
        Some(directory.to_path_buf()),
    );
    let asset_id = repo.get_release(&release_id).await.unwrap().assets[0]
        .id
        .clone();
    (manager, repo, notifier, asset_id)
}

async fn wait_for_status(
    repo: &Repository,
    task_id: &str,
    expected: DownloadStatus,
) -> DownloadTaskView {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    loop {
        let task: DownloadTaskView = repo.get_download_task(task_id).await.unwrap().into();
        if task.status == expected {
            return task;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "timed out waiting for {expected:?}, last snapshot: {task:?}"
        );
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
}

async fn wait_for_temp_len(path: &str, minimum: u64) {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    loop {
        let length = fs::metadata(path)
            .map(|metadata| metadata.len())
            .unwrap_or(0);
        if length >= minimum {
            return;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "timed out waiting for part length {minimum}, last length: {length}"
        );
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
}

async fn wait_for_control_removal(manager: &DownloadManager, task_id: &str) {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    while manager.has_control(task_id).await {
        assert!(
            tokio::time::Instant::now() < deadline,
            "timed out waiting for terminal worker cleanup"
        );
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
}

#[derive(Debug)]
struct HttpRequest {
    path: String,
    headers: HashMap<String, String>,
}

struct LocalHttpServer {
    address: std::net::SocketAddr,
    stop: Arc<AtomicBool>,
    accept_thread: Option<thread::JoinHandle<()>>,
}

impl LocalHttpServer {
    fn start(handler: impl Fn(HttpRequest, TcpStream) + Send + Sync + 'static) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let stop = Arc::new(AtomicBool::new(false));
        let stop_for_thread = stop.clone();
        let handler = Arc::new(handler);
        let accept_thread = thread::spawn(move || loop {
            match listener.accept() {
                Ok((mut stream, _)) => {
                    if stop_for_thread.load(Ordering::SeqCst) {
                        break;
                    }
                    let handler = handler.clone();
                    thread::spawn(move || {
                        if let Some(request) = read_request(&mut stream) {
                            handler(request, stream);
                        }
                    });
                }
                Err(error) => panic!("local HTTP server accept failed: {error}"),
            }
        });
        Self {
            address,
            stop,
            accept_thread: Some(accept_thread),
        }
    }

    fn url(&self, path: &str) -> String {
        format!("http://{}{path}", self.address)
    }
}

impl Drop for LocalHttpServer {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        let _ = TcpStream::connect(self.address);
        if let Some(accept_thread) = self.accept_thread.take() {
            accept_thread.join().unwrap();
        }
    }
}

fn read_request(stream: &mut TcpStream) -> Option<HttpRequest> {
    stream
        .set_read_timeout(Some(Duration::from_secs(2)))
        .unwrap();
    let mut bytes = Vec::with_capacity(1_024);
    let mut buffer = [0_u8; 1_024];
    while !bytes.windows(4).any(|window| window == b"\r\n\r\n") {
        let count = stream.read(&mut buffer).ok()?;
        if count == 0 || bytes.len() + count > 64 * 1_024 {
            return None;
        }
        bytes.extend_from_slice(&buffer[..count]);
    }
    let request = String::from_utf8(bytes).ok()?;
    let mut lines = request.split("\r\n");
    let path = lines.next()?.split_whitespace().nth(1)?.to_owned();
    let headers = lines
        .take_while(|line| !line.is_empty())
        .filter_map(|line| line.split_once(':'))
        .map(|(name, value)| (name.trim().to_ascii_lowercase(), value.trim().to_owned()))
        .collect();
    Some(HttpRequest { path, headers })
}

fn write_prefix_until_paused(stream: &mut TcpStream, headers: &[(&str, String)], prefix: &[u8]) {
    write_response(stream, "200 OK", headers, &[prefix], Duration::ZERO);
    // Keep the body incomplete until the client drops this connection to pause.
    stream.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
    let _ = stream.read(&mut [0]);
}

fn write_response(
    stream: &mut TcpStream,
    status: &str,
    headers: &[(&str, String)],
    chunks: &[&[u8]],
    delay: Duration,
) {
    let mut head = format!("HTTP/1.1 {status}\r\nConnection: close\r\n");
    for (name, value) in headers {
        head.push_str(name);
        head.push_str(": ");
        head.push_str(value);
        head.push_str("\r\n");
    }
    head.push_str("\r\n");
    if stream.write_all(head.as_bytes()).is_err() {
        return;
    }
    for chunk in chunks {
        if !delay.is_zero() {
            thread::sleep(delay);
        }
        if stream.write_all(chunk).is_err() {
            return;
        }
        let _ = stream.flush();
    }
}
