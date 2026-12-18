use octopus_lib::db::repository::Repository;
use octopus_lib::providers::{CanonicalAsset, CanonicalRelease, SourceKind};
use octopus_lib::settings::{AiHeaderRecord, AiProfileRecord, MirrorSetting, TranslationMode};
use sha2::{Digest, Sha384};
use sqlx::sqlite::SqliteConnectOptions;
use sqlx::{Connection, Executor, SqliteConnection};
use std::path::Path;

async fn repo() -> Repository {
    Repository::new_in_memory().await.unwrap()
}

#[tokio::test]
async fn settings_round_trip_preserves_ai_profiles_and_headers() {
    let repo = Repository::new_in_memory().await.unwrap();
    let mut settings = repo.get_settings().await.unwrap();
    settings.translation_mode = TranslationMode::Ai;
    settings.active_ai_profile_id = Some("ai-1".into());
    settings.ai_profiles = vec![AiProfileRecord {
        id: "ai-1".into(),
        name: "DeepSeek 翻译".into(),
        base_url: "https://api.deepseek.com/v1".into(),
        model: "deepseek-chat".into(),
        headers: vec![AiHeaderRecord {
            id: "header-1".into(),
            name: "X-Workspace".into(),
        }],
    }];

    repo.persist_settings(&settings).await.unwrap();
    let loaded = repo.get_settings().await.unwrap();

    assert_eq!(loaded.translation_mode, TranslationMode::Ai);
    assert_eq!(loaded.active_ai_profile_id.as_deref(), Some("ai-1"));
    assert_eq!(loaded.ai_profiles, settings.ai_profiles);
}

#[tokio::test]
async fn persist_settings_rejects_missing_active_ai_profile_without_changing_stored_settings() {
    let repo = Repository::new_in_memory().await.unwrap();
    let mut stored = repo.get_settings().await.unwrap();
    stored.translation_mode = TranslationMode::Ai;
    stored.active_ai_profile_id = Some("ai-1".into());
    stored.ai_profiles = vec![AiProfileRecord {
        id: "ai-1".into(),
        name: "Stored profile".into(),
        base_url: "https://example.com/v1".into(),
        model: "stored-model".into(),
        headers: vec![],
    }];
    repo.persist_settings(&stored).await.unwrap();
    let stored = repo.get_settings().await.unwrap();

    let mut invalid = stored.clone();
    invalid.active_ai_profile_id = Some("missing-profile".into());
    invalid.ai_profiles.clear();

    assert!(repo.persist_settings(&invalid).await.is_err());
    assert_eq!(repo.get_settings().await.unwrap(), stored);
}

#[tokio::test]
async fn migrations_create_all_tables_and_default_group() {
    let repo = repo().await;
    let tables = repo.table_names().await.unwrap();
    for table in [
        "groups",
        "projects",
        "releases",
        "release_assets",
        "translations",
        "sync_state",
    ] {
        assert!(tables.contains(&table.to_string()), "missing {table}");
    }
    let groups = repo.list_groups().await.unwrap();
    assert_eq!(groups[0].name, "默认");
}

#[tokio::test]
async fn file_database_path_is_created_when_missing() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("nested").join("octopus.sqlite");

    let repo = Repository::new_file(&path).await.unwrap();

    assert!(path.exists());
    assert_eq!(repo.list_groups().await.unwrap()[0].name, "默认");
}

async fn seed_first_migration(path: &Path, migration: &str) {
    let options = SqliteConnectOptions::new()
        .filename(path)
        .create_if_missing(true);
    let mut connection = SqliteConnection::connect_with(&options).await.unwrap();
    connection.execute(migration).await.unwrap();
    connection
        .execute(
            "CREATE TABLE _sqlx_migrations (
                version BIGINT PRIMARY KEY,
                description TEXT NOT NULL,
                installed_on TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                success BOOLEAN NOT NULL,
                checksum BLOB NOT NULL,
                execution_time BIGINT NOT NULL
            )",
        )
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO _sqlx_migrations(version, description, success, checksum, execution_time)
         VALUES(1, 'init', TRUE, ?, 0)",
    )
    .bind(Sha384::digest(migration.as_bytes()).to_vec())
    .execute(&mut connection)
    .await
    .unwrap();
    connection.close().await.unwrap();
}

async fn seed_database_through_download_manager_migration(
    path: &Path,
    existing_mirror: Option<(&str, &str, &str, i64)>,
) {
    let options = SqliteConnectOptions::new()
        .filename(path)
        .create_if_missing(true);
    let mut connection = SqliteConnection::connect_with(&options).await.unwrap();
    let migrations = [
        (1_i64, "init", include_str!("../migrations/0001_init.sql")),
        (
            2,
            "settings",
            include_str!("../migrations/0002_settings.sql"),
        ),
        (
            3,
            "ai translation",
            include_str!("fixtures/0003_ai_translation.sql"),
        ),
        (
            4,
            "download manager",
            include_str!("../migrations/0004_download_manager.sql"),
        ),
    ];

    for (_, _, migration) in migrations {
        connection.execute(migration).await.unwrap();
    }
    if let Some((id, name, url_template, sort_order)) = existing_mirror {
        sqlx::query(
            "INSERT INTO download_mirrors(
                id,name,url_template,enabled,sort_order,created_at,updated_at
             ) VALUES(?,?,?,1,?,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",
        )
        .bind(id)
        .bind(name)
        .bind(url_template)
        .bind(sort_order)
        .execute(&mut connection)
        .await
        .unwrap();
    }
    connection
        .execute(
            "CREATE TABLE _sqlx_migrations (
                version BIGINT PRIMARY KEY,
                description TEXT NOT NULL,
                installed_on TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                success BOOLEAN NOT NULL,
                checksum BLOB NOT NULL,
                execution_time BIGINT NOT NULL
            )",
        )
        .await
        .unwrap();
    for (version, description, migration) in migrations {
        sqlx::query(
            "INSERT INTO _sqlx_migrations(version, description, success, checksum, execution_time)
             VALUES(?, ?, TRUE, ?, 0)",
        )
        .bind(version)
        .bind(description)
        .bind(Sha384::digest(migration.as_bytes()).to_vec())
        .execute(&mut connection)
        .await
        .unwrap();
    }
    connection.close().await.unwrap();
}

#[tokio::test]
async fn opens_database_created_through_download_manager_migration() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("octopus.sqlite");
    seed_database_through_download_manager_migration(&path, None).await;

    let repo = Repository::new_file(&path).await.unwrap();

    let tables = repo.table_names().await.unwrap();
    assert!(tables.contains(&"download_tasks".to_owned()));
    assert!(tables.contains(&"ai_translation_profiles".to_owned()));
}

#[tokio::test]
async fn fresh_database_seeds_editable_github_accelerator_without_restoring_deletion() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("octopus.sqlite");
    let repo = Repository::new_file(&path).await.unwrap();

    assert_eq!(
        repo.get_settings().await.unwrap().mirrors,
        vec![MirrorSetting {
            id: "builtin-github-accelerator".into(),
            name: "GitHub 加速".into(),
            url_template: "https://gh-proxy.com/{url}".into(),
            enabled: true,
            sort_order: 0,
        }]
    );

    let mut settings = repo.get_settings().await.unwrap();
    settings.mirrors[0].url_template = "https://user.example/{url}".into();
    repo.persist_settings(&settings).await.unwrap();
    assert_eq!(
        repo.get_settings().await.unwrap().mirrors[0].url_template,
        "https://user.example/{url}"
    );

    settings.mirrors.clear();
    repo.persist_settings(&settings).await.unwrap();
    repo.close().await;

    let reopened = Repository::new_file(&path).await.unwrap();
    assert!(reopened.get_settings().await.unwrap().mirrors.is_empty());
}

#[tokio::test]
async fn github_accelerator_migration_prepends_default_and_preserves_existing_order() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("octopus.sqlite");
    seed_database_through_download_manager_migration(
        &path,
        Some(("custom", "Custom", "https://custom.example/{url}", 0)),
    )
    .await;

    let mirrors = Repository::new_file(&path)
        .await
        .unwrap()
        .get_settings()
        .await
        .unwrap()
        .mirrors;

    assert_eq!(mirrors[0].id, "builtin-github-accelerator");
    assert_eq!(mirrors[0].sort_order, 0);
    assert_eq!(mirrors[1].id, "custom");
    assert_eq!(mirrors[1].sort_order, 1);
}

#[tokio::test]
async fn github_accelerator_migration_does_not_overwrite_same_name_or_reorder_user_data() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("octopus.sqlite");
    seed_database_through_download_manager_migration(
        &path,
        Some(("user-owned", "GitHub 加速", "https://user.example/{url}", 7)),
    )
    .await;

    let mirrors = Repository::new_file(&path)
        .await
        .unwrap()
        .get_settings()
        .await
        .unwrap()
        .mirrors;

    assert_eq!(mirrors.len(), 1);
    assert_eq!(mirrors[0].id, "user-owned");
    assert_eq!(mirrors[0].url_template, "https://user.example/{url}");
    assert_eq!(mirrors[0].sort_order, 7);
}

#[tokio::test]
async fn opens_database_created_from_crlf_first_migration() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("octopus.sqlite");
    let migration = include_str!("../migrations/0001_init.sql")
        .replace("\r\n", "\n")
        .replace('\n', "\r\n");
    seed_first_migration(&path, &migration).await;

    let repo = Repository::new_file(&path).await.unwrap();

    assert!(repo
        .table_names()
        .await
        .unwrap()
        .contains(&"app_settings".to_owned()));
}

#[tokio::test]
async fn rejects_first_migration_with_non_line_ending_changes() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("octopus.sqlite");
    let migration = format!(
        "{}\nCREATE TABLE unexpected_schema_change (id INTEGER);\n",
        include_str!("../migrations/0001_init.sql").replace("\r\n", "\n")
    );
    seed_first_migration(&path, &migration).await;

    assert!(Repository::new_file(&path).await.is_err());
}

#[tokio::test]
async fn release_upsert_is_idempotent_per_project_and_tag() {
    let repo = repo().await;
    let group = repo.ensure_default_group().await.unwrap();
    let github = repo
        .add_or_move_project(&group.id, SourceKind::Github, "octocat", "octopus")
        .await
        .unwrap();
    let gitee = repo
        .add_or_move_project(&group.id, SourceKind::Gitee, "octocat", "octopus")
        .await
        .unwrap();
    let release = sample_release(SourceKind::Github, "v1.0.0");

    repo.upsert_release_with_assets(&github.id, &release)
        .await
        .unwrap();
    repo.upsert_release_with_assets(&github.id, &release)
        .await
        .unwrap();
    repo.upsert_release_with_assets(&gitee.id, &sample_release(SourceKind::Gitee, "v1.0.0"))
        .await
        .unwrap();

    assert_eq!(
        repo.count_releases_for_project(&github.id).await.unwrap(),
        1
    );
    assert_eq!(repo.count_assets_for_project(&github.id).await.unwrap(), 1);
    assert_eq!(repo.count_releases_for_project(&gitee.id).await.unwrap(), 1);
}

#[tokio::test]
async fn lists_releases_by_published_at_desc_and_preserves_original_body() {
    let repo = repo().await;
    let group = repo.ensure_default_group().await.unwrap();
    let project = repo
        .add_or_move_project(&group.id, SourceKind::Github, "cli", "cli")
        .await
        .unwrap();
    let mut older = sample_release(SourceKind::Github, "v1.0.0");
    older.published_at = Some("2026-01-01T00:00:00Z".into());
    older.original_body = "older body".into();
    let mut newer = sample_release(SourceKind::Github, "v2.0.0");
    newer.published_at = Some("2026-02-01T00:00:00Z".into());
    newer.original_body = "newer body".into();

    repo.upsert_release_with_assets(&project.id, &older)
        .await
        .unwrap();
    repo.upsert_release_with_assets(&project.id, &newer)
        .await
        .unwrap();

    let releases = repo.list_releases(&project.id).await.unwrap();
    assert_eq!(releases[0].tag_name, "v2.0.0");
    assert_eq!(releases[1].tag_name, "v1.0.0");
    assert_eq!(releases[0].original_body, "newer body");
    assert_eq!(releases[0].translation.status, "blocked");
}

#[tokio::test]
async fn retains_only_the_50_most_recent_releases_per_project() {
    let repo = repo().await;
    let group = repo.ensure_default_group().await.unwrap();
    let project_a = repo
        .add_or_move_project(&group.id, SourceKind::Github, "retention", "project-a")
        .await
        .unwrap();
    let project_b = repo
        .add_or_move_project(&group.id, SourceKind::Github, "retention", "project-b")
        .await
        .unwrap();
    let mut oldest_release_id = None;

    for minute in 0..=50 {
        let tag = format!("v{minute:02}");
        let mut release = sample_release(SourceKind::Github, &tag);
        release.published_at = Some(format!("2026-01-01T00:{minute:02}:00Z"));
        let release_id = repo
            .upsert_release_with_assets(&project_a.id, &release)
            .await
            .unwrap();
        if minute == 0 {
            oldest_release_id = Some(release_id);
        }
    }

    repo.upsert_release_with_assets(
        &project_b.id,
        &sample_release(SourceKind::Github, "independent"),
    )
    .await
    .unwrap();

    assert_eq!(
        repo.count_releases_for_project(&project_a.id)
            .await
            .unwrap(),
        50
    );
    assert_eq!(
        repo.count_assets_for_project(&project_a.id).await.unwrap(),
        50
    );

    let releases = repo.list_releases(&project_a.id).await.unwrap();
    assert_eq!(releases.len(), 50);
    assert_eq!(releases.first().unwrap().tag_name, "v50");
    assert_eq!(releases.last().unwrap().tag_name, "v01");
    assert!(releases.iter().all(|release| release.tag_name != "v00"));
    assert!(repo.get_release(&oldest_release_id.unwrap()).await.is_err());

    assert_eq!(
        repo.count_releases_for_project(&project_b.id)
            .await
            .unwrap(),
        1
    );
    assert_eq!(
        repo.project_view(&project_a.id)
            .await
            .unwrap()
            .latest_release_id,
        Some(releases[0].id.clone()),
    );
}
fn sample_release(source: SourceKind, tag: &str) -> CanonicalRelease {
    CanonicalRelease {
        source,
        external_id: format!("id-{tag}"),
        tag_name: tag.into(),
        title: Some(tag.into()),
        original_body: "body".into(),
        published_at: Some("2026-01-01T00:00:00Z".into()),
        source_url: Some(format!("https://example.test/{tag}")),
        author_name: Some("author".into()),
        is_draft: false,
        is_prerelease: false,
        metadata_json: "{}".into(),
        assets: vec![CanonicalAsset {
            external_id: format!("asset-{tag}"),
            name: format!("{tag}.zip"),
            download_url: format!("https://example.test/{tag}.zip"),
            content_type: Some("application/zip".into()),
            size_bytes: Some(10),
            download_count: Some(1),
        }],
    }
}

#[tokio::test]
async fn fallback_order_survives_pruning_and_attachment_sets_are_reconciled() {
    use octopus_lib::providers::{normalizer::normalize_tag, FetchResult};
    let db = repo().await;
    let group = db.ensure_default_group().await.unwrap();
    let p = db.add_or_move_project(&group.id, SourceKind::Github, "a", "tags").await.unwrap();
    let record = db.get_project_record(&p.id).await.unwrap();
    let batch = FetchResult {
        releases: (1..=100).rev().map(|n| normalize_tag(SourceKind::Github,format!("v{n}"))).collect(),
        etag: None, last_modified: None, http_status: 200,
    };
    for _ in 0..2 {
        db.apply_sync_result(&record, &batch, "2026-01-01T00:00:00Z").await.unwrap();
        let rows = db.list_releases(&p.id).await.unwrap();
        assert_eq!(rows.len(), 50);
        assert_eq!(rows[0].tag_name,"v100");
        assert_eq!(rows[49].tag_name,"v51");
        assert_eq!(db.project_view(&p.id).await.unwrap().latest_release_id, Some(rows[0].id.clone()));
    }
    let mut release = sample_release(SourceKind::Github,"v100");
    let id = db.upsert_release_with_assets(&p.id,&release).await.unwrap();
    release.assets.clear();
    release.metadata_json = r#"{"assets_complete":false}"#.into();
    db.upsert_release_with_assets(&p.id,&release).await.unwrap();
    assert_eq!(db.get_release(&id).await.unwrap().assets.len(),1);
    release.metadata_json = r#"{"assets_complete":true}"#.into();
    db.upsert_release_with_assets(&p.id,&release).await.unwrap();
    assert!(db.get_release(&id).await.unwrap().assets.is_empty());
}
