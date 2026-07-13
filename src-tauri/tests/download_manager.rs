use octopus_lib::db::models::{
    DownloadFailure, DownloadStatus, DownloadTaskView, NewDownloadTask,
};
use octopus_lib::db::repository::{Repository, RepositoryError};
use octopus_lib::downloads::create_download_task;
use octopus_lib::providers::{CanonicalAsset, CanonicalRelease, SourceKind};
use octopus_lib::settings::SettingsRecord;
use sqlx::{Connection, SqliteConnection};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
#[cfg(windows)]
use std::process::Command;

#[tokio::test]
async fn create_task_reserves_incrementing_final_names_and_unique_hidden_parts() {
    let repo = Repository::new_in_memory().await.unwrap();
    let directory = tempfile::tempdir().unwrap();
    let asset_id = reservation_fixture(&repo, directory.path(), "octopus.zip").await;
    let expected_directory = fs::canonicalize(directory.path()).unwrap();

    let first = create_download_task(&repo, &asset_id, "original").await.unwrap();
    let second = create_download_task(&repo, &asset_id, "original").await.unwrap();
    let third = create_download_task(&repo, &asset_id, "original").await.unwrap();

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

    let task = create_download_task(&repo, &asset_id, "original").await.unwrap();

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
    let final_names = tasks.iter().map(|task| task.file_name.clone()).collect::<HashSet<_>>();
    let temporary_paths = tasks
        .iter()
        .map(|task| task.temporary_path.clone())
        .collect::<HashSet<_>>();

    assert_eq!(final_names.len(), tasks.len());
    assert_eq!(temporary_paths.len(), tasks.len());
    assert!(tasks.iter().all(|task| Path::new(&task.temporary_path).is_file()));
    assert!(tasks.iter().all(|task| !Path::new(&task.destination_path).exists()));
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

        let task = create_download_task(&repo, &asset_id, "original").await.unwrap();
        let destination = PathBuf::from(&task.destination_path);
        let temporary = PathBuf::from(&task.temporary_path);

        assert_eq!(destination.parent(), Some(expected_directory.as_path()), "source name: {asset_name}");
        assert_eq!(temporary.parent(), Some(expected_directory.as_path()), "source name: {asset_name}");
        assert!(!task.file_name.contains(['/', '\\']), "source name: {asset_name}");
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

        let error = create_download_task(&repo, &asset_id, "original").await.unwrap_err();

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

    let error = create_download_task(&repo, &asset_id, "original").await.unwrap_err();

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
    sqlx::query("DROP TABLE download_tasks").execute(&mut connection).await.unwrap();

    let error = create_download_task(&repo, &asset_id, "original").await.unwrap_err();

    assert_eq!(error.code(), "download_failed");
    assert!(fs::read_dir(directory).unwrap().next().is_none());
}

#[tokio::test]
async fn repository_inserts_and_lists_complete_snapshots_newest_first() {
    let repo = Repository::new_in_memory().await.unwrap();
    let first = repo.insert_download_task(&new_task("first", "original")).await.unwrap();
    let second = repo.insert_download_task(&new_task("second", "mirror")).await.unwrap();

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
    let inserted = repo.insert_download_task(&new_task("progress", "mirror")).await.unwrap();
    let started = repo.mark_download_started(&inserted.id, Some(2_000)).await.unwrap();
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
    let completed = repo.insert_download_task(&new_task("completed", "original")).await.unwrap();
    repo.mark_download_started(&completed.id, Some(10)).await.unwrap();
    let completed = repo
        .update_download_status(&completed.id, DownloadStatus::Completed, None)
        .await
        .unwrap();
    assert_eq!(completed.status, DownloadStatus::Completed);
    assert_eq!(completed.error_code, None);
    assert_eq!(completed.error_message, None);
    assert!(completed.completed_at.is_some());

    let failed = repo.insert_download_task(&new_task("failed", "mirror")).await.unwrap();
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

    let queued = repo.insert_download_task(&new_task("queued", "original")).await.unwrap();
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
    let queued = repo.insert_download_task(&new_task("queued", "original")).await.unwrap();

    let downloading = repo.insert_download_task(&new_task("downloading", "mirror")).await.unwrap();
    repo.mark_download_started(&downloading.id, Some(1_000)).await.unwrap();
    repo.update_download_progress(&downloading.id, 400, None).await.unwrap();

    let paused = repo.insert_download_task(&new_task("paused", "original")).await.unwrap();
    repo.mark_download_started(&paused.id, Some(2_000)).await.unwrap();
    repo.update_download_progress(&paused.id, 900, None).await.unwrap();
    repo.update_download_status(&paused.id, DownloadStatus::Paused, None)
        .await
        .unwrap();

    let completed = repo.insert_download_task(&new_task("completed-terminal", "original")).await.unwrap();
    repo.mark_download_started(&completed.id, None).await.unwrap();
    let completed = repo
        .update_download_status(&completed.id, DownloadStatus::Completed, None)
        .await
        .unwrap();

    let failed = repo.insert_download_task(&new_task("failed-terminal", "mirror")).await.unwrap();
    repo.mark_download_started(&failed.id, None).await.unwrap();
    let failed = repo
        .update_download_status(
            &failed.id,
            DownloadStatus::Failed,
            Some(DownloadFailure { code: "disk_full".into(), message: "disk is full".into() }),
        )
        .await
        .unwrap();

    let canceled = repo.insert_download_task(&new_task("canceled-terminal", "original")).await.unwrap();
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
    assert_eq!(by_id[queued.id.as_str()].status, DownloadStatus::Interrupted);
    assert_eq!(by_id[downloading.id.as_str()].status, DownloadStatus::Interrupted);
    assert_eq!(by_id[paused.id.as_str()].status, DownloadStatus::Interrupted);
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
    let asset_id = repo.get_release(&release_id).await.unwrap().assets[0].id.clone();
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
        Self { path: path.to_owned(), restored: false }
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
    let release_id = repo.upsert_release_with_assets(&project.id, &release).await.unwrap();
    let mut settings = SettingsRecord::default();
    settings.download_directory = Some(directory.to_string_lossy().into_owned());
    repo.persist_settings(&settings).await.unwrap();
    repo.get_release(&release_id).await.unwrap().assets[0].id.clone()
}

fn new_task(name: &str, source_kind: &str) -> NewDownloadTask {
    NewDownloadTask {
        asset_id: format!("asset-{name}"),
        project_name: "owner/repo".into(),
        release_tag: "v1.0.0".into(),
        file_name: format!("{name}.zip"),
        source_id: if source_kind == "original" { "original".into() } else { "mirror-one".into() },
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
