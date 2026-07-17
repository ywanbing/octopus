use octopus_lib::db::repository::Repository;
use octopus_lib::providers::{CanonicalRelease, FetchResult, SourceKind};
use sqlx::sqlite::SqliteConnectOptions;
use sqlx::SqlitePool;
use tempfile::TempDir;

async fn file_repo() -> (TempDir, std::path::PathBuf, Repository) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("sync-cancellation.sqlite");
    let repo = Repository::new_file(&path).await.unwrap();
    (dir, path, repo)
}

fn release(tag: &str) -> CanonicalRelease {
    CanonicalRelease {
        source: SourceKind::Github,
        external_id: tag.into(),
        tag_name: tag.into(),
        title: Some(tag.into()),
        original_body: format!("notes for {tag}"),
        published_at: Some("2026-07-17T00:00:00Z".into()),
        source_url: Some(format!(
            "https://github.com/acme/octopus/releases/tag/{tag}"
        )),
        author_name: Some("acme".into()),
        is_draft: false,
        is_prerelease: false,
        metadata_json: "{}".into(),
        assets: vec![],
    }
}

#[tokio::test]
async fn restore_sync_state_reinstates_every_column_and_deletes_a_new_state() {
    let repo = Repository::new_in_memory().await.unwrap();
    let group = repo.ensure_default_group().await.unwrap();
    let project = repo
        .add_or_move_project(&group.id, SourceKind::Github, "acme", "octopus")
        .await
        .unwrap();

    repo.upsert_sync_state(
        "project",
        &project.id,
        "github",
        "retrying",
        2,
        Some("2026-07-16T00:00:00Z"),
        Some("2026-07-17T01:00:00Z"),
        Some("2026-07-17T01:02:00Z"),
        Some("transient"),
        Some("network"),
        Some("etag-before"),
        Some("modified-before"),
        Some(503),
    )
    .await
    .unwrap();
    let before = repo
        .get_sync_state("project", &project.id)
        .await
        .unwrap()
        .unwrap();

    repo.upsert_sync_state(
        "project",
        &project.id,
        "github",
        "syncing",
        2,
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    repo.restore_sync_state("project", &project.id, Some(&before))
        .await
        .unwrap();
    assert_eq!(
        repo.get_sync_state("project", &project.id).await.unwrap(),
        Some(before)
    );

    let fresh = repo
        .add_or_move_project(&group.id, SourceKind::Github, "acme", "fresh")
        .await
        .unwrap();
    repo.upsert_sync_state(
        "project",
        &fresh.id,
        "github",
        "syncing",
        0,
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    repo.restore_sync_state("project", &fresh.id, None)
        .await
        .unwrap();
    assert_eq!(
        repo.get_sync_state("project", &fresh.id).await.unwrap(),
        None
    );
}

#[tokio::test]
async fn apply_sync_result_rolls_back_the_whole_batch_when_a_later_release_fails() {
    let (_dir, path, repo) = file_repo().await;
    let group = repo.ensure_default_group().await.unwrap();
    let project_view = repo
        .add_or_move_project(&group.id, SourceKind::Github, "acme", "octopus")
        .await
        .unwrap();
    let project = repo.get_project_record(&project_view.id).await.unwrap();

    let options = SqliteConnectOptions::new().filename(&path);
    let test_pool = SqlitePool::connect_with(options).await.unwrap();
    sqlx::query(
        "CREATE TRIGGER reject_v2 BEFORE INSERT ON releases \
         WHEN NEW.tag_name='v2.0.0' BEGIN SELECT RAISE(ABORT, 'forced second release failure'); END",
    )
    .execute(&test_pool)
    .await
    .unwrap();

    let result = FetchResult {
        releases: vec![release("v1.0.0"), release("v2.0.0")],
        etag: Some("etag-new".into()),
        last_modified: None,
        http_status: 200,
    };
    assert!(repo
        .apply_sync_result(&project, &result, "2026-07-17T02:00:00Z")
        .await
        .is_err());
    assert_eq!(
        repo.count_releases_for_project(&project.id)
            .await
            .unwrap(),
        0
    );
    assert_eq!(
        repo.project_view(&project.id)
            .await
            .unwrap()
            .latest_release_id,
        None
    );
    assert_eq!(
        repo.get_sync_state("project", &project.id).await.unwrap(),
        None
    );
}
