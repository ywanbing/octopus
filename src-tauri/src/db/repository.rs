use super::models::*;
use crate::providers::{CanonicalRelease, FetchResult, SourceKind};
use crate::settings::{
    AiHeaderRecord, AiProfileRecord, MirrorSetting, SettingsRecord, TranslationMode,
    TranslationProviderId, TranslationProviderRecord,
};
use chrono::{SecondsFormat, Utc};
use sha2::{Digest, Sha256, Sha384};
use sqlx::{
    migrate::Migrator,
    sqlite::{SqliteConnectOptions, SqlitePoolOptions},
    Row, Sqlite, SqliteConnection, SqlitePool, Transaction,
};
use std::path::{Path, PathBuf};
use tauri::Manager;
use uuid::Uuid;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AssetDownloadSnapshot {
    pub asset_id: String,
    pub project_name: String,
    pub release_tag: String,
    pub file_name: String,
    pub original_url: String,
    pub digest: Option<String>,
    pub source: SourceKind,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DownloadMirrorSnapshot {
    pub name: String,
    pub url_template: String,
}

const RELEASE_RETENTION_LIMIT: i64 = 50;
#[cfg(debug_assertions)]
pub fn debug_data_dir_override() -> Option<PathBuf> {
    std::env::var_os("OCTOPUS_DATA_DIR")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
}

#[cfg(not(debug_assertions))]
pub fn debug_data_dir_override() -> Option<PathBuf> {
    None
}

async fn repair_line_ending_migration_checksums(
    pool: &SqlitePool,
    migrator: &Migrator,
) -> Result<(), sqlx::Error> {
    let migrations_table_exists: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='_sqlx_migrations')",
    )
    .fetch_one(pool)
    .await?;
    if !migrations_table_exists {
        return Ok(());
    }

    for migration in migrator.iter() {
        let stored_checksum = sqlx::query_scalar::<_, Vec<u8>>(
            "SELECT checksum FROM _sqlx_migrations WHERE version = ? AND success = TRUE",
        )
        .bind(migration.version)
        .fetch_optional(pool)
        .await?;
        let Some(stored_checksum) = stored_checksum else {
            continue;
        };
        if stored_checksum.as_slice() == migration.checksum.as_ref() {
            continue;
        }

        let crlf_sql = migration.sql.replace("\r\n", "\n").replace('\n', "\r\n");
        let crlf_checksum = Sha384::digest(crlf_sql.as_bytes());
        if stored_checksum.as_slice() != crlf_checksum.as_slice() {
            continue;
        }

        sqlx::query("UPDATE _sqlx_migrations SET checksum = ? WHERE version = ? AND checksum = ?")
            .bind(migration.checksum.as_ref())
            .bind(migration.version)
            .bind(stored_checksum)
            .execute(pool)
            .await?;
    }
    Ok(())
}

#[derive(Debug, thiserror::Error)]
pub enum RepositoryError {
    #[error("database: {0}")]
    Sqlx(#[from] sqlx::Error),
    #[error("io: {0}")]
    Io(#[from] std::io::Error),
    #[error("invalid source: {0}")]
    Source(String),
    #[error("invalid download state for {id}: cannot transition to {target:?}")]
    InvalidDownloadState { id: String, target: DownloadStatus },
    #[error("invalid download status: {0}")]
    InvalidDownloadStatus(String),
    #[error("invalid download byte count: {0}")]
    InvalidDownloadBytes(String),
    #[error("not found")]
    NotFound,
}

#[derive(Clone)]
pub struct Repository {
    pub(crate) pool: SqlitePool,
}

pub struct PendingSyncResult {
    transaction: Transaction<'static, Sqlite>,
}

impl PendingSyncResult {
    pub async fn commit(self) -> Result<(), RepositoryError> {
        self.transaction.commit().await?;
        Ok(())
    }
}

impl Repository {
    pub async fn new_in_memory() -> Result<Self, RepositoryError> {
        Self::connect("sqlite::memory:").await
    }
    pub async fn new_app_data(app: &tauri::AppHandle) -> Result<Self, RepositoryError> {
        let dir = match debug_data_dir_override() {
            Some(dir) => dir,
            None => app
                .path()
                .app_data_dir()
                .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e.to_string()))?,
        };
        Self::new_file(dir.join("octopus.sqlite")).await
    }

    pub async fn new_file(path: impl AsRef<Path>) -> Result<Self, RepositoryError> {
        let path = path.as_ref();
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let options = SqliteConnectOptions::new()
            .filename(path)
            .create_if_missing(true);
        Self::connect_options(options).await
    }
    #[cfg(debug_assertions)]
    pub async fn close(self) {
        self.pool.close().await;
    }

    async fn connect(url: &str) -> Result<Self, RepositoryError> {
        Self::connect_options(
            url.parse::<SqliteConnectOptions>()
                .map_err(|e| RepositoryError::Sqlx(sqlx::Error::Protocol(e.to_string())))?,
        )
        .await
    }
    async fn connect_options(options: SqliteConnectOptions) -> Result<Self, RepositoryError> {
        let pool = SqlitePoolOptions::new()
            .max_connections(5)
            .after_connect(|conn, _| {
                Box::pin(async move {
                    sqlx::query("PRAGMA foreign_keys=ON")
                        .execute(&mut *conn)
                        .await?;
                    sqlx::query("PRAGMA journal_mode=WAL")
                        .execute(&mut *conn)
                        .await?;
                    Ok(())
                })
            })
            .connect_with(options)
            .await?;
        let migrator = sqlx::migrate!("./migrations");
        repair_line_ending_migration_checksums(&pool, &migrator).await?;
        migrator
            .run(&pool)
            .await
            .map_err(|e| RepositoryError::Sqlx(sqlx::Error::Protocol(e.to_string())))?;
        let repo = Self { pool };
        repo.ensure_default_group().await?;
        Ok(repo)
    }
    pub async fn table_names(&self) -> Result<Vec<String>, RepositoryError> {
        Ok(
            sqlx::query("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
                .fetch_all(&self.pool)
                .await?
                .into_iter()
                .map(|r| r.get::<String, _>("name"))
                .collect(),
        )
    }
    pub async fn ensure_default_group(&self) -> Result<GroupView, RepositoryError> {
        match self.create_group("默认").await {
            Ok(group) => Ok(group),
            Err(_) => self.group_by_name("默认").await,
        }
    }
    pub async fn create_group(&self, name: &str) -> Result<GroupView, RepositoryError> {
        let now = now();
        let id = Uuid::new_v4().to_string();
        sqlx::query("INSERT INTO groups(id,name,sort_order,created_at,updated_at) VALUES(?,?,(SELECT COALESCE(MAX(sort_order)+1,0) FROM groups),?,?)").bind(&id).bind(name.trim()).bind(&now).bind(&now).execute(&self.pool).await?;
        self.group_by_id(&id).await
    }
    async fn group_by_name(&self, name: &str) -> Result<GroupView, RepositoryError> {
        let id: String = sqlx::query("SELECT id FROM groups WHERE name=?")
            .bind(name)
            .fetch_one(&self.pool)
            .await?
            .get("id");
        self.group_by_id(&id).await
    }
    async fn group_by_id(&self, id: &str) -> Result<GroupView, RepositoryError> {
        let row = sqlx::query("SELECT id,name,sort_order FROM groups WHERE id=?")
            .bind(id)
            .fetch_one(&self.pool)
            .await?;
        Ok(GroupView {
            id: row.get("id"),
            name: row.get("name"),
            sort_order: row.get("sort_order"),
            projects: vec![],
        })
    }
    pub async fn list_groups(&self) -> Result<Vec<GroupView>, RepositoryError> {
        let mut tx = self.pool.begin().await?;
        let rows = sqlx::query("SELECT id,name,sort_order FROM groups ORDER BY sort_order,name")
            .fetch_all(&mut *tx)
            .await?;
        let projects = sqlx::query("SELECT p.*, COALESCE(s.status,'idle') sync_status, s.error_message sync_message, s.last_success_at FROM projects p LEFT JOIN sync_state s ON s.entity_type='project' AND s.entity_id=p.id ORDER BY p.display_name")
            .fetch_all(&mut *tx).await?;
        tx.commit().await?;
        let mut by_group = std::collections::HashMap::<String, Vec<ProjectView>>::new();
        for row in projects {
            let project = row_to_project_view(row)?;
            by_group.entry(project.group_id.clone()).or_default().push(project);
        }
        let mut groups = Vec::with_capacity(rows.len());
        for row in rows {
            let id: String = row.get("id");
            let projects = by_group.remove(&id).unwrap_or_default();
            groups.push(GroupView {
                id,
                name: row.get("name"),
                sort_order: row.get("sort_order"),
                projects,
            });
        }
        Ok(groups)
    }
    pub async fn list_projects_for_group(
        &self,
        group_id: &str,
    ) -> Result<Vec<ProjectView>, RepositoryError> {
        let rows = sqlx::query("SELECT p.*, COALESCE(s.status,'idle') sync_status, s.error_message sync_message, s.last_success_at FROM projects p LEFT JOIN sync_state s ON s.entity_type='project' AND s.entity_id=p.id WHERE p.group_id=? ORDER BY p.display_name").bind(group_id).fetch_all(&self.pool).await?;
        rows.into_iter().map(row_to_project_view).collect()
    }
    pub async fn add_or_move_project(
        &self,
        group_id: &str,
        source: SourceKind,
        owner: &str,
        repo: &str,
    ) -> Result<ProjectView, RepositoryError> {
        let owner = owner.trim();
        let repo_name = repo.trim();
        let now = now();
        if owner.is_empty() || repo_name.is_empty() {
            return Err(RepositoryError::NotFound);
        }
        let existing = sqlx::query("SELECT id FROM projects WHERE source=? AND owner=? AND repo=?")
            .bind(source.as_str())
            .bind(owner)
            .bind(repo_name)
            .fetch_optional(&self.pool)
            .await?;
        let id = if let Some(row) = existing {
            let id: String = row.get("id");
            sqlx::query("UPDATE projects SET group_id=?, updated_at=? WHERE id=?")
                .bind(group_id)
                .bind(&now)
                .bind(&id)
                .execute(&self.pool)
                .await?;
            id
        } else {
            let id = Uuid::new_v4().to_string();
            let display = format!("{owner}/{repo_name}");
            let repo_url = source.repo_url(owner, repo_name);
            sqlx::query("INSERT INTO projects(id,group_id,source,owner,repo,display_name,repo_url,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)").bind(&id).bind(group_id).bind(source.as_str()).bind(owner).bind(repo_name).bind(display).bind(repo_url).bind(&now).bind(&now).execute(&self.pool).await?;
            id
        };
        self.project_view(&id).await
    }
    pub async fn move_project(
        &self,
        project_id: &str,
        group_id: &str,
    ) -> Result<ProjectView, RepositoryError> {
        sqlx::query("UPDATE projects SET group_id=?, updated_at=? WHERE id=?")
            .bind(group_id)
            .bind(now())
            .bind(project_id)
            .execute(&self.pool)
            .await?;
        self.project_view(project_id).await
    }
    pub async fn get_project_record(
        &self,
        project_id: &str,
    ) -> Result<ProjectRecord, RepositoryError> {
        let row = sqlx::query("SELECT * FROM projects WHERE id=?")
            .bind(project_id)
            .fetch_one(&self.pool)
            .await?;
        Ok(ProjectRecord {
            id: row.get("id"),
            group_id: row.get("group_id"),
            source: SourceKind::try_from(row.get::<String, _>("source").as_str())
                .map_err(RepositoryError::Source)?,
            owner: row.get("owner"),
            repo: row.get("repo"),
            display_name: row.get("display_name"),
            repo_url: row.get("repo_url"),
            latest_release_id: row.get("latest_release_id"),
        })
    }
    pub async fn project_view(&self, project_id: &str) -> Result<ProjectView, RepositoryError> {
        let row = sqlx::query("SELECT p.*, COALESCE(s.status,'idle') sync_status, s.error_message sync_message, s.last_success_at FROM projects p LEFT JOIN sync_state s ON s.entity_type='project' AND s.entity_id=p.id WHERE p.id=?").bind(project_id).fetch_one(&self.pool).await?;
        row_to_project_view(row)
    }
    pub async fn upsert_release_with_assets(
        &self,
        project_id: &str,
        release: &CanonicalRelease,
    ) -> Result<String, RepositoryError> {
        let mut transaction = self.pool.begin().await?;
        let id = upsert_release_with_assets_on(&mut transaction, project_id, release).await?;
        prune_releases_for_project_on(&mut transaction, project_id).await?;
        transaction.commit().await?;
        Ok(id)
    }
    pub async fn prune_releases_for_project(
        &self,
        project_id: &str,
    ) -> Result<(), RepositoryError> {
        let mut transaction = self.pool.begin().await?;
        prune_releases_for_project_on(&mut transaction, project_id).await?;
        transaction.commit().await?;
        Ok(())
    }
    pub async fn apply_sync_result(
        &self,
        project: &ProjectRecord,
        result: &FetchResult,
        synced_at: &str,
    ) -> Result<(), RepositoryError> {
        self.prepare_sync_result(project, result, synced_at)
            .await?
            .commit()
            .await
    }

    pub async fn prepare_sync_result(
        &self,
        project: &ProjectRecord,
        result: &FetchResult,
        synced_at: &str,
    ) -> Result<PendingSyncResult, RepositoryError> {
        let mut transaction = self.pool.begin().await?;
        if result.http_status != 304 {
            // Tags have no publication date. Reset obsolete ranks and preserve provider order.
            sqlx::query("UPDATE releases SET tag_rank=NULL WHERE project_id=? AND tag_rank IS NOT NULL")
                .bind(&project.id).execute(&mut *transaction).await?;
            for (rank, release) in result.releases.iter().enumerate() {
                let id = upsert_release_with_assets_on(&mut transaction, &project.id, release).await?;
                if release.published_at.is_none() && !release.is_draft {
                    sqlx::query("UPDATE releases SET tag_rank=? WHERE id=?")
                        .bind(rank as i64).bind(&id).execute(&mut *transaction).await?;
                }
            }
        }
        prune_releases_for_project_on(&mut transaction, &project.id).await?;
        upsert_sync_state_on(
            &mut transaction,
            "project",
            &project.id,
            project.source.as_str(),
            "ready",
            0,
            Some(synced_at),
            None,
            None,
            None,
            None,
            result.etag.as_deref(),
            result.last_modified.as_deref(),
            Some(result.http_status as i64),
        )
        .await?;
        Ok(PendingSyncResult { transaction })
    }
    pub async fn count_releases_for_project(
        &self,
        project_id: &str,
    ) -> Result<i64, RepositoryError> {
        Ok(
            sqlx::query("SELECT COUNT(*) c FROM releases WHERE project_id=?")
                .bind(project_id)
                .fetch_one(&self.pool)
                .await?
                .get("c"),
        )
    }
    pub async fn count_assets_for_project(&self, project_id: &str) -> Result<i64, RepositoryError> {
        Ok(sqlx::query("SELECT COUNT(*) c FROM release_assets a JOIN releases r ON r.id=a.release_id WHERE r.project_id=?").bind(project_id).fetch_one(&self.pool).await?.get("c"))
    }
    pub async fn list_releases(
        &self,
        project_id: &str,
    ) -> Result<Vec<ReleaseView>, RepositoryError> {
        self.release_views(Some(project_id), None).await
    }
    pub async fn get_release(&self, release_id: &str) -> Result<ReleaseView, RepositoryError> {
        self.release_views(None, Some(release_id)).await?.pop().ok_or(RepositoryError::NotFound)
    }
    async fn release_views(&self, project_id: Option<&str>, release_id: Option<&str>) -> Result<Vec<ReleaseView>, RepositoryError> {
        let mut tx = self.pool.begin().await?;
        let mut query = sqlx::QueryBuilder::new("SELECT r.*, p.source AS project_source, t.source_hash, t.status, t.translated_body, t.blocked_reason, t.provider_id, t.language FROM releases r JOIN projects p ON p.id=r.project_id JOIN translations t ON t.release_id=r.id AND t.language='zh-CN' WHERE ");
        if let Some(id) = release_id {
            query.push("r.id=").push_bind(id);
        } else {
            query.push("r.project_id=").push_bind(project_id);
        }
        query.push(" ORDER BY r.published_at DESC NULLS LAST,r.tag_rank ASC NULLS LAST,r.updated_at DESC,r.id DESC LIMIT ").push_bind(RELEASE_RETENTION_LIMIT);
        let rows = query.build().fetch_all(&mut *tx).await?;
        let Some(first) = rows.first() else { return Ok(Vec::new()); };
        let project_source = SourceKind::try_from(first.get::<&str,_>("project_source")).map_err(RepositoryError::Source)?;
        let mut sources = vec![DownloadSourceView {
            id: "original".into(),
            kind: "original".into(),
            name: None,
        }];
        if project_source == SourceKind::Github {
            let mirror_rows = sqlx::query(
                "SELECT id,name FROM download_mirrors WHERE enabled=1 ORDER BY sort_order,id",
            )
            .fetch_all(&mut *tx)
            .await?;
            sources.reserve(mirror_rows.len());
            sources.extend(mirror_rows.into_iter().map(|mirror| DownloadSourceView {
                id: mirror.get("id"),
                kind: "mirror".into(),
                name: Some(mirror.get("name")),
            }));
        }
        let mut assets_query = sqlx::QueryBuilder::new("SELECT * FROM release_assets WHERE release_id IN (");
        let mut ids = assets_query.separated(",");
        for row in &rows { ids.push_bind(row.get::<&str,_>("id")); }
        assets_query.push(") ORDER BY name,id");
        let mut by_release = std::collections::HashMap::<String, Vec<ReleaseAssetView>>::new();
        for asset in assets_query.build().fetch_all(&mut *tx).await? {
            by_release.entry(asset.get("release_id")).or_default().push(ReleaseAssetView {
                id: asset.get("id"), name: asset.get("name"), download_url: asset.get("download_url"),
                content_type: asset.get("content_type"), size_bytes: asset.get("size_bytes"),
                download_count: asset.get("download_count"), download_sources: sources.clone(),
            });
        }
        tx.commit().await?;
        Ok(rows.iter().map(|row| {
        let assets = by_release.remove(row.get::<&str,_>("id")).unwrap_or_default();
        let tr = row;
        let release_hash: String = row.get("checksum");
        let translation_hash: String = tr.get("source_hash");
        let hash_matches = release_hash == translation_hash;
        let stored_status: String = tr.get("status");
        let status = if hash_matches {
            stored_status
        } else {
            "stale".to_owned()
        };
        let translated_body = if hash_matches {
            tr.get("translated_body")
        } else {
            None
        };
        let blocked_reason = if hash_matches {
            tr.get("blocked_reason")
        } else {
            None
        };
        ReleaseView {
            id: row.get("id"),
            project_id: row.get("project_id"),
            tag_name: row.get("tag_name"),
            title: row.get("title"),
            original_body: row.get("original_body"),
            published_at: row.get("published_at"),
            source_url: row.get("source_url"),
            author_name: row.get("author_name"),
            is_prerelease: row.get::<i64, _>("is_prerelease") != 0,
            assets,
            translation: TranslationView {
                language: tr.get("language"),
                provider_id: tr.get("provider_id"),
                status,
                blocked_reason,
                translated_body,
            },
        }
        }).collect())
    }
    pub async fn load_asset_download_snapshot(
        &self,
        asset_id: &str,
    ) -> Result<AssetDownloadSnapshot, RepositoryError> {
        let row = sqlx::query(
            "SELECT a.id AS asset_id,
                    p.display_name AS project_name,
                    p.source AS project_source,
                    r.tag_name AS release_tag,
                    r.metadata_json, a.external_id,
                    a.name AS file_name,
                    a.download_url AS original_url
             FROM release_assets a
             JOIN releases r ON r.id=a.release_id
             JOIN projects p ON p.id=r.project_id
             WHERE a.id=?",
        )
        .bind(asset_id)
        .fetch_optional(&self.pool)
        .await?
        .ok_or(RepositoryError::NotFound)?;
        let project_source: String = row.get("project_source");
        Ok(AssetDownloadSnapshot {
            asset_id: row.get("asset_id"),
            project_name: row.get("project_name"),
            release_tag: row.get("release_tag"),
            file_name: row.get("file_name"),
            original_url: row.get("original_url"),
            digest: serde_json::from_str::<serde_json::Value>(row.get("metadata_json")).ok()
                .and_then(|v| v["assetDigests"][row.get::<&str,_>("external_id")].as_str().map(str::to_owned)),
            source: SourceKind::try_from(project_source.as_str())
                .map_err(RepositoryError::Source)?,
        })
    }

    pub async fn load_download_mirror(
        &self,
        mirror_id: &str,
    ) -> Result<DownloadMirrorSnapshot, RepositoryError> {
        let row =
            sqlx::query("SELECT name,url_template FROM download_mirrors WHERE id=? AND enabled=1")
                .bind(mirror_id)
                .fetch_optional(&self.pool)
                .await?
                .ok_or(RepositoryError::NotFound)?;
        Ok(DownloadMirrorSnapshot {
            name: row.get("name"),
            url_template: row.get("url_template"),
        })
    }
    pub async fn load_download_directory(&self) -> Result<Option<String>, RepositoryError> {
        let row = sqlx::query("SELECT download_directory FROM app_settings WHERE id=1")
            .fetch_one(&self.pool)
            .await?;
        Ok(row.get("download_directory"))
    }

    pub async fn load_translation_job(
        &self,
        release_id: &str,
        language: &str,
    ) -> Result<TranslationJob, RepositoryError> {
        let row = sqlx::query("SELECT r.id,r.title,r.original_body,r.checksum,t.source_hash,t.provider_id,t.status,t.translated_body FROM releases r JOIN translations t ON t.release_id=r.id AND t.language=? WHERE r.id=?")
            .bind(language).bind(release_id).fetch_one(&self.pool).await?;
        Ok(TranslationJob {
            release_id: row.get("id"),
            title: row.get("title"),
            body: row.get("original_body"),
            source_hash: row.get("checksum"),
            translation_source_hash: row.get("source_hash"),
            provider_id: row.get("provider_id"),
            status: row.get("status"),
            translated_body: row.get("translated_body"),
        })
    }
    pub async fn prepare_translation_job(
        &self,
        release_id: &str,
        language: &str,
        expected_hash: &str,
        provider_id: &str,
    ) -> Result<bool, RepositoryError> {
        let result = sqlx::query("UPDATE translations SET provider_id=?,source_hash=?,status='retrying',blocked_reason=NULL,translated_body=CASE WHEN source_hash=? THEN translated_body ELSE NULL END,updated_at=? WHERE release_id=? AND language=? AND EXISTS(SELECT 1 FROM releases WHERE id=? AND checksum=?)")
            .bind(provider_id).bind(expected_hash).bind(expected_hash).bind(now()).bind(release_id).bind(language).bind(release_id).bind(expected_hash).execute(&self.pool).await?;
        Ok(result.rows_affected() == 1)
    }
    pub async fn compare_and_mark_translation_ready(
        &self,
        release_id: &str,
        language: &str,
        expected_hash: &str,
        provider_id: &str,
        translated_body: &str,
    ) -> Result<bool, RepositoryError> {
        let result = sqlx::query("UPDATE translations SET provider_id=?,source_hash=?,status='ready',blocked_reason=NULL,translated_body=?,updated_at=? WHERE release_id=? AND language=? AND source_hash=? AND provider_id=? AND status='retrying' AND EXISTS(SELECT 1 FROM releases WHERE id=? AND checksum=?)")
            .bind(provider_id).bind(expected_hash).bind(translated_body).bind(now()).bind(release_id).bind(language).bind(expected_hash).bind(provider_id).bind(release_id).bind(expected_hash).execute(&self.pool).await?;
        Ok(result.rows_affected() == 1)
    }
    pub async fn compare_and_mark_translation_error(
        &self,
        release_id: &str,
        language: &str,
        expected_hash: &str,
        provider_id: &str,
        status: &str,
        blocked_reason: &str,
    ) -> Result<bool, RepositoryError> {
        let result = sqlx::query("UPDATE translations SET provider_id=?,source_hash=?,status=?,blocked_reason=?,updated_at=? WHERE release_id=? AND language=? AND source_hash=? AND provider_id=? AND status='retrying' AND EXISTS(SELECT 1 FROM releases WHERE id=? AND checksum=?)")
            .bind(provider_id).bind(expected_hash).bind(status).bind(blocked_reason).bind(now()).bind(release_id).bind(language).bind(expected_hash).bind(provider_id).bind(release_id).bind(expected_hash).execute(&self.pool).await?;
        Ok(result.rows_affected() == 1)
    }
    pub async fn upsert_sync_state(
        &self,
        entity_type: &str,
        entity_id: &str,
        source: &str,
        status: &str,
        attempt_count: i64,
        last_success_at: Option<&str>,
        last_failure_at: Option<&str>,
        next_retry_at: Option<&str>,
        error_kind: Option<&str>,
        error_message: Option<&str>,
        etag: Option<&str>,
        last_modified: Option<&str>,
        http_status: Option<i64>,
    ) -> Result<(), RepositoryError> {
        let mut transaction = self.pool.begin().await?;
        upsert_sync_state_on(
            &mut transaction,
            entity_type,
            entity_id,
            source,
            status,
            attempt_count,
            last_success_at,
            last_failure_at,
            next_retry_at,
            error_kind,
            error_message,
            etag,
            last_modified,
            http_status,
        )
        .await?;
        transaction.commit().await?;
        Ok(())
    }
    pub async fn get_sync_state(
        &self,
        entity_type: &str,
        entity_id: &str,
    ) -> Result<Option<SyncStateRecord>, RepositoryError> {
        Ok(
            sqlx::query("SELECT * FROM sync_state WHERE entity_type=? AND entity_id=?")
                .bind(entity_type)
                .bind(entity_id)
                .fetch_optional(&self.pool)
                .await?
                .map(|r| SyncStateRecord {
                    id: r.get("id"),
                    entity_type: r.get("entity_type"),
                    entity_id: r.get("entity_id"),
                    source: r.get("source"),
                    status: r.get("status"),
                    etag: r.get("etag"),
                    last_modified: r.get("last_modified"),
                    last_http_status: r.get("last_http_status"),
                    attempt_count: r.get("attempt_count"),
                    last_success_at: r.get("last_success_at"),
                    last_failure_at: r.get("last_failure_at"),
                    next_retry_at: r.get("next_retry_at"),
                    error_kind: r.get("error_kind"),
                    error_message: r.get("error_message"),
                    created_at: r.get("created_at"),
                    updated_at: r.get("updated_at"),
                }),
        )
    }
    pub async fn restore_sync_state(
        &self,
        entity_type: &str,
        entity_id: &str,
        snapshot: Option<&SyncStateRecord>,
    ) -> Result<(), RepositoryError> {
        match snapshot {
            Some(state) => {
                sqlx::query("INSERT INTO sync_state(id,entity_type,entity_id,source,status,etag,last_modified,last_http_status,attempt_count,last_success_at,last_failure_at,next_retry_at,error_kind,error_message,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(entity_type,entity_id) DO UPDATE SET id=excluded.id,source=excluded.source,status=excluded.status,etag=excluded.etag,last_modified=excluded.last_modified,last_http_status=excluded.last_http_status,attempt_count=excluded.attempt_count,last_success_at=excluded.last_success_at,last_failure_at=excluded.last_failure_at,next_retry_at=excluded.next_retry_at,error_kind=excluded.error_kind,error_message=excluded.error_message,created_at=excluded.created_at,updated_at=excluded.updated_at")
                    .bind(&state.id)
                    .bind(&state.entity_type)
                    .bind(&state.entity_id)
                    .bind(&state.source)
                    .bind(&state.status)
                    .bind(&state.etag)
                    .bind(&state.last_modified)
                    .bind(state.last_http_status)
                    .bind(state.attempt_count)
                    .bind(&state.last_success_at)
                    .bind(&state.last_failure_at)
                    .bind(&state.next_retry_at)
                    .bind(&state.error_kind)
                    .bind(&state.error_message)
                    .bind(&state.created_at)
                    .bind(&state.updated_at)
                    .execute(&self.pool)
                    .await?;
            }
            None => {
                sqlx::query("DELETE FROM sync_state WHERE entity_type=? AND entity_id=?")
                    .bind(entity_type)
                    .bind(entity_id)
                    .execute(&self.pool)
                    .await?;
            }
        }
        Ok(())
    }
    pub async fn set_sync_attempts(
        &self,
        entity_type: &str,
        entity_id: &str,
        attempts: i64,
        last_success_at: Option<&str>,
    ) -> Result<(), RepositoryError> {
        self.upsert_sync_state(
            entity_type,
            entity_id,
            "github",
            "retrying",
            attempts,
            last_success_at,
            None,
            None,
            None,
            None,
            None,
            None,
            None,
        )
        .await
    }
    pub async fn insert_download_task(
        &self,
        task: &NewDownloadTask,
    ) -> Result<DownloadTaskView, RepositoryError> {
        self.insert_download_task_with_id(&Uuid::new_v4().to_string(), task)
            .await
    }

    pub async fn insert_download_task_with_id(
        &self,
        id: &str,
        task: &NewDownloadTask,
    ) -> Result<DownloadTaskView, RepositoryError> {
        let timestamp = now();
        let total_bytes = task.total_bytes.map(sqlite_download_bytes).transpose()?;
        sqlx::query("INSERT INTO download_tasks(id,asset_id,project_name,release_tag,file_name,source_id,source_kind,source_name,resolved_url,destination_path,temporary_path,status,bytes_written,total_bytes,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,'queued',0,?,?,?)")
            .bind(id)
            .bind(&task.asset_id)
            .bind(&task.project_name)
            .bind(&task.release_tag)
            .bind(&task.file_name)
            .bind(&task.source_id)
            .bind(&task.source_kind)
            .bind(&task.source_name)
            .bind(&task.resolved_url)
            .bind(&task.destination_path)
            .bind(&task.temporary_path)
            .bind(total_bytes)
            .bind(&timestamp)
            .bind(&timestamp)
            .execute(&self.pool)
            .await?;
        Ok(self.get_download_task(id).await?.into())
    }

    pub async fn list_download_tasks(&self) -> Result<Vec<DownloadTaskView>, RepositoryError> {
        sqlx::query("SELECT * FROM download_tasks ORDER BY created_at DESC, id DESC")
            .fetch_all(&self.pool)
            .await?
            .into_iter()
            .map(row_to_download_task_record)
            .map(|record| record.map(DownloadTaskView::from))
            .collect()
    }

    pub async fn get_download_task(&self, id: &str) -> Result<DownloadTaskRecord, RepositoryError> {
        let row = sqlx::query("SELECT * FROM download_tasks WHERE id=?")
            .bind(id)
            .fetch_optional(&self.pool)
            .await?
            .ok_or(RepositoryError::NotFound)?;
        row_to_download_task_record(row)
    }

    pub async fn mark_download_started(
        &self,
        id: &str,
        total: Option<u64>,
    ) -> Result<DownloadTaskView, RepositoryError> {
        let total = total.map(sqlite_download_bytes).transpose()?;
        let result = sqlx::query("UPDATE download_tasks SET status='downloading',total_bytes=COALESCE(?,total_bytes),error_code=NULL,error_message=NULL,completed_at=NULL,updated_at=? WHERE id=? AND status IN ('queued','paused','interrupted')")
            .bind(total)
            .bind(now())
            .bind(id)
            .execute(&self.pool)
            .await?;
        self.download_update_result(id, DownloadStatus::Downloading, result.rows_affected())
            .await
    }

    pub async fn update_download_progress(
        &self,
        id: &str,
        bytes: u64,
        total: Option<u64>,
    ) -> Result<DownloadTaskView, RepositoryError> {
        let bytes = sqlite_download_bytes(bytes)?;
        let total = total.map(sqlite_download_bytes).transpose()?;
        let result = sqlx::query("UPDATE download_tasks SET bytes_written=?,total_bytes=COALESCE(?,total_bytes),updated_at=? WHERE id=? AND status='downloading'")
            .bind(bytes)
            .bind(total)
            .bind(now())
            .bind(id)
            .execute(&self.pool)
            .await?;
        self.download_update_result(id, DownloadStatus::Downloading, result.rows_affected())
            .await
    }

    pub async fn reset_download_progress(
        &self,
        id: &str,
        bytes: u64,
        total: Option<u64>,
    ) -> Result<DownloadTaskView, RepositoryError> {
        let bytes = sqlite_download_bytes(bytes)?;
        let total = total.map(sqlite_download_bytes).transpose()?;
        let result = sqlx::query("UPDATE download_tasks SET bytes_written=?,total_bytes=?,updated_at=? WHERE id=? AND status='downloading'")
            .bind(bytes)
            .bind(total)
            .bind(now())
            .bind(id)
            .execute(&self.pool)
            .await?;
        self.download_update_result(id, DownloadStatus::Downloading, result.rows_affected())
            .await
    }

    pub async fn update_download_status(
        &self,
        id: &str,
        status: DownloadStatus,
        error: Option<DownloadFailure>,
    ) -> Result<DownloadTaskView, RepositoryError> {
        let timestamp = now();
        let result = match status {
            DownloadStatus::Paused => {
                sqlx::query("UPDATE download_tasks SET status='paused',error_code=NULL,error_message=NULL,completed_at=NULL,updated_at=? WHERE id=? AND status='downloading'")
                    .bind(&timestamp).bind(id).execute(&self.pool).await?
            }
            DownloadStatus::Completed => {
                sqlx::query("UPDATE download_tasks SET status='completed',error_code=NULL,error_message=NULL,completed_at=?,updated_at=? WHERE id=? AND status='downloading'")
                    .bind(&timestamp).bind(&timestamp).bind(id).execute(&self.pool).await?
            }
            DownloadStatus::Failed => {
                let (code, message) = error
                    .map(|failure| (Some(failure.code), Some(failure.message)))
                    .unwrap_or((None, None));
                sqlx::query("UPDATE download_tasks SET status='failed',error_code=?,error_message=?,completed_at=?,updated_at=? WHERE id=? AND status IN ('queued','downloading','paused','interrupted')")
                    .bind(code).bind(message).bind(&timestamp).bind(&timestamp).bind(id).execute(&self.pool).await?
            }
            DownloadStatus::Canceled => {
                sqlx::query("UPDATE download_tasks SET status='canceled',error_code=NULL,error_message=NULL,completed_at=?,updated_at=? WHERE id=? AND status IN ('queued','downloading','paused','interrupted')")
                    .bind(&timestamp).bind(&timestamp).bind(id).execute(&self.pool).await?
            }
            DownloadStatus::Interrupted => {
                sqlx::query("UPDATE download_tasks SET status='interrupted',error_code=NULL,error_message=NULL,completed_at=NULL,updated_at=? WHERE id=? AND status IN ('queued','downloading','paused')")
                    .bind(&timestamp).bind(id).execute(&self.pool).await?
            }
            DownloadStatus::Queued | DownloadStatus::Downloading => {
                return Err(RepositoryError::InvalidDownloadState {
                    id: id.to_owned(),
                    target: status,
                });
            }
        };
        self.download_update_result(id, status, result.rows_affected())
            .await
    }

    pub async fn interrupt_active_downloads(
        &self,
    ) -> Result<Vec<DownloadTaskRecord>, RepositoryError> {
        sqlx::query("UPDATE download_tasks SET status='interrupted',error_code=NULL,error_message=NULL,completed_at=NULL,updated_at=? WHERE status IN ('queued','downloading','paused') RETURNING *")
            .bind(now())
            .fetch_all(&self.pool)
            .await?
            .into_iter()
            .map(row_to_download_task_record)
            .collect()
    }

    async fn download_update_result(
        &self,
        id: &str,
        target: DownloadStatus,
        rows_affected: u64,
    ) -> Result<DownloadTaskView, RepositoryError> {
        if rows_affected != 1 {
            return Err(RepositoryError::InvalidDownloadState {
                id: id.to_owned(),
                target,
            });
        }
        Ok(self.get_download_task(id).await?.into())
    }

    pub async fn get_settings(&self) -> Result<SettingsRecord, RepositoryError> {
        let app_settings = sqlx::query(
            "SELECT proxy_url,download_directory,translation_mode,active_ai_profile_id,active_translation_provider FROM app_settings WHERE id=1",
        )
        .fetch_one(&self.pool)
        .await?;
        let translation_mode_value: String = app_settings.get("translation_mode");
        let translation_mode = TranslationMode::try_from(translation_mode_value.as_str())
            .map_err(RepositoryError::Source)?;
        let active_value: String = app_settings.get("active_translation_provider");
        let active_translation_provider = TranslationProviderId::try_from(active_value.as_str())
            .map_err(RepositoryError::Source)?;
        let mirrors = sqlx::query("SELECT id,name,url_template,enabled,sort_order FROM download_mirrors ORDER BY sort_order,id")
            .fetch_all(&self.pool).await?.into_iter().map(|row| MirrorSetting {
                id: row.get("id"), name: row.get("name"), url_template: row.get("url_template"),
                enabled: row.get::<i64,_>("enabled") != 0, sort_order: row.get("sort_order"),
            }).collect();
        let header_rows = sqlx::query(
            "SELECT id,profile_id,name FROM ai_translation_headers ORDER BY sort_order,id",
        )
        .fetch_all(&self.pool)
        .await?;
        let mut headers_by_profile: std::collections::HashMap<String, Vec<AiHeaderRecord>> =
            std::collections::HashMap::new();
        for row in header_rows {
            headers_by_profile
                .entry(row.get("profile_id"))
                .or_default()
                .push(AiHeaderRecord {
                    id: row.get("id"),
                    name: row.get("name"),
                });
        }
        let ai_profiles = sqlx::query(
            "SELECT id,name,base_url,model FROM ai_translation_profiles ORDER BY sort_order,id",
        )
        .fetch_all(&self.pool)
        .await?
        .into_iter()
        .map(|row| {
            let id: String = row.get("id");
            AiProfileRecord {
                headers: headers_by_profile.remove(&id).unwrap_or_default(),
                id,
                name: row.get("name"),
                base_url: row.get("base_url"),
                model: row.get("model"),
            }
        })
        .collect();
        let rows = sqlx::query("SELECT provider_id,endpoint,app_id,project_id,region FROM translation_provider_settings").fetch_all(&self.pool).await?;
        let mut by_id = std::collections::HashMap::new();
        for row in rows {
            let value: String = row.get("provider_id");
            let provider_id =
                TranslationProviderId::try_from(value.as_str()).map_err(RepositoryError::Source)?;
            by_id.insert(
                provider_id,
                TranslationProviderRecord {
                    provider_id,
                    endpoint: row.get("endpoint"),
                    app_id: row.get("app_id"),
                    project_id: row.get("project_id"),
                    region: row.get("region"),
                },
            );
        }
        let translation_providers = TranslationProviderId::ALL
            .into_iter()
            .map(|provider_id| {
                by_id
                    .remove(&provider_id)
                    .unwrap_or_else(|| TranslationProviderRecord::default_for(provider_id))
            })
            .collect();
        Ok(SettingsRecord {
            proxy_url: app_settings.get("proxy_url"),
            download_directory: app_settings.get("download_directory"),
            mirrors,
            translation_mode,
            active_ai_profile_id: app_settings.get("active_ai_profile_id"),
            ai_profiles,
            active_translation_provider,
            translation_providers,
        })
    }

    pub async fn persist_settings(&self, settings: &SettingsRecord) -> Result<(), RepositoryError> {
        if let Some(active_profile_id) = settings.active_ai_profile_id.as_deref() {
            let matching_profiles = settings
                .ai_profiles
                .iter()
                .filter(|profile| profile.id == active_profile_id)
                .take(2)
                .count();
            if matching_profiles != 1 {
                return Err(RepositoryError::Source(format!(
                    "active AI profile must reference exactly one configured profile: {active_profile_id}"
                )));
            }
        }

        let mut transaction = self.pool.begin().await?;
        let timestamp = now();
        sqlx::query("UPDATE app_settings SET active_ai_profile_id=NULL WHERE id=1")
            .execute(&mut *transaction)
            .await?;
        sqlx::query("DELETE FROM ai_translation_profiles")
            .execute(&mut *transaction)
            .await?;
        for (profile_order, profile) in settings.ai_profiles.iter().enumerate() {
            sqlx::query("INSERT INTO ai_translation_profiles(id,name,base_url,model,sort_order,updated_at) VALUES(?,?,?,?,?,?)")
                .bind(&profile.id).bind(&profile.name).bind(&profile.base_url).bind(&profile.model)
                .bind(profile_order as i64).bind(&timestamp).execute(&mut *transaction).await?;
            for (header_order, header) in profile.headers.iter().enumerate() {
                sqlx::query("INSERT INTO ai_translation_headers(id,profile_id,name,sort_order,updated_at) VALUES(?,?,?,?,?)")
                    .bind(&header.id).bind(&profile.id).bind(&header.name)
                    .bind(header_order as i64).bind(&timestamp).execute(&mut *transaction).await?;
            }
        }
        sqlx::query("UPDATE app_settings SET proxy_url=?,download_directory=?,translation_mode=?,active_ai_profile_id=?,active_translation_provider=?,updated_at=? WHERE id=1")
            .bind(&settings.proxy_url).bind(&settings.download_directory)
            .bind(settings.translation_mode.as_str()).bind(&settings.active_ai_profile_id)
            .bind(settings.active_translation_provider.as_str()).bind(&timestamp)
            .execute(&mut *transaction).await?;
        sqlx::query("DELETE FROM download_mirrors")
            .execute(&mut *transaction)
            .await?;
        for mirror in &settings.mirrors {
            sqlx::query("INSERT INTO download_mirrors(id,name,url_template,enabled,sort_order,created_at,updated_at) VALUES(?,?,?,?,?,?,?)")
                .bind(&mirror.id).bind(&mirror.name).bind(&mirror.url_template).bind(mirror.enabled as i64).bind(mirror.sort_order).bind(&timestamp).bind(&timestamp).execute(&mut *transaction).await?;
        }
        for provider in &settings.translation_providers {
            sqlx::query("INSERT INTO translation_provider_settings(provider_id,endpoint,app_id,project_id,region,updated_at) VALUES(?,?,?,?,?,?) ON CONFLICT(provider_id) DO UPDATE SET endpoint=excluded.endpoint,app_id=excluded.app_id,project_id=excluded.project_id,region=excluded.region,updated_at=excluded.updated_at")
                .bind(provider.provider_id.as_str()).bind(&provider.endpoint).bind(&provider.app_id).bind(&provider.project_id).bind(&provider.region).bind(&timestamp).execute(&mut *transaction).await?;
        }
        transaction.commit().await?;
        Ok(())
    }
}
fn sqlite_download_bytes(value: u64) -> Result<i64, RepositoryError> {
    i64::try_from(value).map_err(|_| RepositoryError::InvalidDownloadBytes(value.to_string()))
}

fn row_to_download_task_record(
    row: sqlx::sqlite::SqliteRow,
) -> Result<DownloadTaskRecord, RepositoryError> {
    let status: String = row.get("status");
    let bytes_written: i64 = row.get("bytes_written");
    let total_bytes: Option<i64> = row.get("total_bytes");
    Ok(DownloadTaskRecord {
        id: row.get("id"),
        asset_id: row.get("asset_id"),
        project_name: row.get("project_name"),
        release_tag: row.get("release_tag"),
        file_name: row.get("file_name"),
        source_id: row.get("source_id"),
        source_kind: row.get("source_kind"),
        source_name: row.get("source_name"),
        resolved_url: row.get("resolved_url"),
        destination_path: row.get("destination_path"),
        temporary_path: row.get("temporary_path"),
        status: DownloadStatus::try_from(status.as_str())
            .map_err(RepositoryError::InvalidDownloadStatus)?,
        bytes_written: u64::try_from(bytes_written)
            .map_err(|_| RepositoryError::InvalidDownloadBytes(bytes_written.to_string()))?,
        total_bytes: total_bytes
            .map(|value| {
                u64::try_from(value)
                    .map_err(|_| RepositoryError::InvalidDownloadBytes(value.to_string()))
            })
            .transpose()?,
        error_code: row.get("error_code"),
        error_message: row.get("error_message"),
        created_at: row.get("created_at"),
        updated_at: row.get("updated_at"),
        completed_at: row.get("completed_at"),
    })
}

fn row_to_project_view(row: sqlx::sqlite::SqliteRow) -> Result<ProjectView, RepositoryError> {
    Ok(ProjectView {
        id: row.get("id"),
        group_id: row.get("group_id"),
        source: SourceKind::try_from(row.get::<String, _>("source").as_str())
            .map_err(RepositoryError::Source)?,
        owner: row.get("owner"),
        repo: row.get("repo"),
        display_name: row.get("display_name"),
        repo_url: row.get("repo_url"),
        sync_status: row.get("sync_status"),
        sync_message: row.get("sync_message"),
        last_success_at: row.get("last_success_at"),
        latest_release_id: row.get("latest_release_id"),
    })
}
async fn upsert_release_with_assets_on(
    connection: &mut SqliteConnection,
    project_id: &str,
    release: &CanonicalRelease,
) -> Result<String, RepositoryError> {
    if release.is_draft {
        return Ok(String::new());
    }
    let now = now();
    let checksum = checksum(&release.original_body);
    let existing = sqlx::query("SELECT id FROM releases WHERE project_id=? AND tag_name=?")
        .bind(project_id)
        .bind(&release.tag_name)
        .fetch_optional(&mut *connection)
        .await?;
    let id = existing
        .map(|r| r.get::<String, _>("id"))
        .unwrap_or_else(|| Uuid::new_v4().to_string());
    sqlx::query("INSERT INTO releases(id,project_id,source,external_id,tag_name,title,original_body,published_at,source_url,author_name,is_draft,is_prerelease,checksum,metadata_json,fetched_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(project_id,tag_name) DO UPDATE SET external_id=excluded.external_id,title=excluded.title,original_body=excluded.original_body,published_at=excluded.published_at,source_url=excluded.source_url,author_name=excluded.author_name,is_prerelease=excluded.is_prerelease,checksum=excluded.checksum,metadata_json=excluded.metadata_json,fetched_at=excluded.fetched_at,updated_at=excluded.updated_at")
        .bind(&id)
        .bind(project_id)
        .bind(release.source.as_str())
        .bind(&release.external_id)
        .bind(&release.tag_name)
        .bind(&release.title)
        .bind(&release.original_body)
        .bind(&release.published_at)
        .bind(&release.source_url)
        .bind(&release.author_name)
        .bind(release.is_draft as i64)
        .bind(release.is_prerelease as i64)
        .bind(&checksum)
        .bind(&release.metadata_json)
        .bind(&now)
        .bind(&now)
        .execute(&mut *connection)
        .await?;
    let metadata: serde_json::Value = serde_json::from_str(&release.metadata_json).unwrap_or_default();
    if metadata["assets_complete"] != false {
        let incoming = release.assets.iter().map(|a| a.external_id.as_str()).collect::<Vec<_>>();
        sqlx::query("DELETE FROM release_assets WHERE release_id=? AND external_id NOT IN (SELECT value FROM json_each(?))")
            .bind(&id).bind(sqlx::types::Json(incoming)).execute(&mut *connection).await?;
    }
    for asset in &release.assets {
        sqlx::query("INSERT INTO release_assets(id,release_id,external_id,name,download_url,content_type,size_bytes,download_count,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(release_id,external_id) DO UPDATE SET name=excluded.name,download_url=excluded.download_url,content_type=excluded.content_type,size_bytes=excluded.size_bytes,download_count=excluded.download_count,updated_at=excluded.updated_at")
            .bind(Uuid::new_v4().to_string())
            .bind(&id)
            .bind(&asset.external_id)
            .bind(&asset.name)
            .bind(&asset.download_url)
            .bind(&asset.content_type)
            .bind(asset.size_bytes)
            .bind(asset.download_count)
            .bind(&now)
            .bind(&now)
            .execute(&mut *connection)
            .await?;
    }
    // Do not interrupt an in-flight job. A changed checksum fences old responses.
    sqlx::query("INSERT INTO translations(id,release_id,language,provider_id,source_hash,status,blocked_reason,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(release_id,language) DO UPDATE SET status='stale',blocked_reason='source_changed',updated_at=excluded.updated_at WHERE translations.source_hash<>excluded.source_hash")
        .bind(Uuid::new_v4().to_string())
        .bind(&id)
        .bind("zh-CN")
        .bind("unconfigured")
        .bind(&checksum)
        .bind("blocked")
        .bind("provider_unconfigured")
        .bind(&now)
        .bind(&now)
        .execute(&mut *connection)
        .await?;
    Ok(id)
}

async fn prune_releases_for_project_on(
    connection: &mut SqliteConnection,
    project_id: &str,
) -> Result<(), RepositoryError> {
    sqlx::query("DELETE FROM releases WHERE project_id=? AND id NOT IN (SELECT id FROM releases WHERE project_id=? ORDER BY published_at DESC NULLS LAST, tag_rank ASC NULLS LAST, updated_at DESC, id DESC LIMIT ?)")
        .bind(project_id)
        .bind(project_id)
        .bind(RELEASE_RETENTION_LIMIT)
        .execute(&mut *connection)
        .await?;
    sqlx::query("UPDATE projects SET latest_release_id=(SELECT id FROM releases WHERE project_id=? ORDER BY published_at DESC NULLS LAST, tag_rank ASC NULLS LAST, updated_at DESC, id DESC LIMIT 1) WHERE id=?")
        .bind(project_id)
        .bind(project_id)
        .execute(&mut *connection)
        .await?;
    Ok(())
}

#[allow(clippy::too_many_arguments)]
async fn upsert_sync_state_on(
    connection: &mut SqliteConnection,
    entity_type: &str,
    entity_id: &str,
    source: &str,
    status: &str,
    attempt_count: i64,
    last_success_at: Option<&str>,
    last_failure_at: Option<&str>,
    next_retry_at: Option<&str>,
    error_kind: Option<&str>,
    error_message: Option<&str>,
    etag: Option<&str>,
    last_modified: Option<&str>,
    http_status: Option<i64>,
) -> Result<(), RepositoryError> {
    let now = now();
    sqlx::query("INSERT INTO sync_state(id,entity_type,entity_id,source,status,attempt_count,last_success_at,last_failure_at,next_retry_at,error_kind,error_message,etag,last_modified,last_http_status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(entity_type,entity_id) DO UPDATE SET status=excluded.status,attempt_count=excluded.attempt_count,last_success_at=COALESCE(excluded.last_success_at,sync_state.last_success_at),last_failure_at=excluded.last_failure_at,next_retry_at=excluded.next_retry_at,error_kind=excluded.error_kind,error_message=excluded.error_message,etag=COALESCE(excluded.etag,sync_state.etag),last_modified=COALESCE(excluded.last_modified,sync_state.last_modified),last_http_status=COALESCE(excluded.last_http_status,sync_state.last_http_status),updated_at=excluded.updated_at")
        .bind(Uuid::new_v4().to_string())
        .bind(entity_type)
        .bind(entity_id)
        .bind(source)
        .bind(status)
        .bind(attempt_count)
        .bind(last_success_at)
        .bind(last_failure_at)
        .bind(next_retry_at)
        .bind(error_kind)
        .bind(error_message)
        .bind(etag)
        .bind(last_modified)
        .bind(http_status)
        .bind(&now)
        .bind(&now)
        .execute(&mut *connection)
        .await?;
    Ok(())
}

fn now() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}
fn checksum(body: &str) -> String {
    format!("{:x}", Sha256::digest(body.as_bytes()))
}
