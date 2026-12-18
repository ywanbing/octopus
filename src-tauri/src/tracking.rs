use crate::{db::{models::DownloadSourceView, repository::{Repository, RepositoryError}}, providers::SourceKind, AppState, CommandError};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use sqlx::Row;
use tauri_plugin_dialog::DialogExt;
use uuid::Uuid;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FeedItem {
    id: String,
    project_id: String,
    tag: String,
    title: Option<String>,
    published_at: Option<String>,
    prerelease: bool,
    read: bool,
    latest: bool,
}

async fn summaries(repo: &Repository) -> Result<Vec<FeedItem>, RepositoryError> {
    let rows = sqlx::query("SELECT r.id,r.project_id,r.tag_name,r.title,r.published_at,r.is_prerelease,r.is_read,
             p.latest_release_id IS r.id AS latest
        FROM releases r JOIN projects p ON r.project_id=p.id
        ORDER BY r.published_at DESC NULLS LAST,r.tag_rank ASC NULLS LAST,r.updated_at DESC,r.id DESC")
        .fetch_all(&repo.pool).await?;
    Ok(rows.into_iter().map(|row| FeedItem {
        id: row.get("id"), project_id: row.get("project_id"), tag: row.get("tag_name"),
        title: row.get("title"), published_at: row.get("published_at"), prerelease: row.get("is_prerelease"),
        read: row.get("is_read"), latest: row.get("latest"),
    }).collect())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TimelineEntry {
    id: String,
    project_id: String,
    tag_name: String,
    title: Option<String>,
    published_at: Option<String>,
    is_prerelease: bool,
    asset_count: i64,
    translation: crate::db::models::TranslationView,
}

#[tauri::command]
pub async fn list_release_summaries(project_id: String, state: tauri::State<'_, AppState>) -> Result<Vec<TimelineEntry>, CommandError> {
    timeline(&state.repo, &project_id).await
}

// Only after single-instance ownership is established. No prior network job can still finish.
pub(crate) async fn recover_running_jobs(repo: &Repository) -> Result<(), RepositoryError> {
    let mut tx = repo.pool.begin().await?;
    sqlx::query("UPDATE translations SET status='failed', blocked_reason='provider_transient' WHERE status='retrying' AND blocked_reason IS NULL")
        .execute(&mut *tx).await?;
    sqlx::query("UPDATE sync_state SET status='failed', error_kind='interrupted', error_message=NULL WHERE status='syncing' AND entity_type='project'")
        .execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(())
}

async fn timeline(repo: &Repository, project_id: &str) -> Result<Vec<TimelineEntry>, CommandError> {
    let rows = sqlx::query("SELECT r.id,r.project_id,r.tag_name,r.title,r.published_at,r.is_prerelease,
            (SELECT COUNT(*) FROM release_assets a WHERE a.release_id=r.id) AS asset_count,
            t.provider_id, t.blocked_reason, CASE WHEN t.source_hash=r.checksum THEN t.status ELSE 'stale' END AS status
        FROM releases r JOIN translations t ON r.id=t.release_id AND t.language='zh-CN'
        WHERE r.project_id=? ORDER BY r.published_at DESC NULLS LAST,r.tag_rank ASC NULLS LAST,r.updated_at DESC,r.id DESC")
        .bind(project_id).fetch_all(&repo.pool).await.map_err(RepositoryError::from)?;
    Ok(rows.into_iter().map(|row| TimelineEntry {
        id: row.get("id"), project_id: row.get("project_id"), tag_name: row.get("tag_name"),
        title: row.get("title"), published_at: row.get("published_at"), is_prerelease: row.get("is_prerelease"),
        asset_count: row.get("asset_count"),
        translation: crate::db::models::TranslationView {
            language:"zh-CN".into(), provider_id: row.get("provider_id"), status: row.get("status"),
            blocked_reason: row.get("blocked_reason"), translated_body: None,
        },
    }).collect())
}

#[tauri::command]
pub async fn release_feed(state: tauri::State<'_, AppState>) -> Result<Vec<FeedItem>, CommandError> {
    Ok(summaries(&state.repo).await?)
}

async fn mark(repo: &Repository, ids: &[String]) -> Result<(), RepositoryError> {
    // Mark only the versions visible at click time, never a concurrent sync's new rows.
    let mut tx = repo.pool.begin().await?;
    for chunk in ids.chunks(500) {
        let mut builder = sqlx::QueryBuilder::new("UPDATE releases SET is_read=1 WHERE id IN (");
        let mut separated = builder.separated(",");
        for id in chunk { separated.push_bind(id); }
        builder.push(")").build().execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok(())
}

#[tauri::command]
pub async fn mark_read(ids: Vec<String>, state: tauri::State<'_, AppState>) -> Result<(), CommandError> {
    Ok(mark(&state.repo, &ids).await?)
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LibraryAction { Rename, DeleteGroup, Remove }

async fn manage(repo: &Repository, action: LibraryAction, id: &str, name: Option<&str>) -> Result<(), RepositoryError> {
    let mut tx = repo.pool.begin().await?;
    let result = match action {
        LibraryAction::Rename => {
            let name = name.map(str::trim).filter(|name| !name.is_empty()).ok_or(RepositoryError::NotFound)?;
            sqlx::query("UPDATE groups SET name=?, updated_at=? WHERE id=? AND name!='默认'")
                .bind(name).bind(Utc::now().to_rfc3339()).bind(id).execute(&mut *tx).await?
        }
        LibraryAction::DeleteGroup => sqlx::query("DELETE FROM groups WHERE id=? AND name!='默认' AND NOT EXISTS (SELECT 1 FROM projects WHERE group_id=groups.id)")
            .bind(id).execute(&mut *tx).await?,
        LibraryAction::Remove => {
            sqlx::query("DELETE FROM sync_state WHERE (entity_type='project' AND entity_id=?) OR (entity_type='release' AND entity_id IN (SELECT id FROM releases WHERE project_id=?)) OR (entity_type='translation' AND entity_id IN (SELECT t.id FROM translations t JOIN releases r ON r.id=t.release_id WHERE r.project_id=?))")
                .bind(id).bind(id).bind(id).execute(&mut *tx).await?;
            sqlx::query("DELETE FROM projects WHERE id=?").bind(id).execute(&mut *tx).await?
        }
    };
    if result.rows_affected() != 1 { return Err(RepositoryError::NotFound); }
    tx.commit().await?;
    Ok(())
}

#[tauri::command]
pub async fn manage_library(action: LibraryAction, id: String, name: Option<String>, state: tauri::State<'_, AppState>) -> Result<(), CommandError> {
    if matches!(action, LibraryAction::Remove) {
        state.sync_manager.cancel(&id).await.map_err(|e| CommandError::new("cancel_sync_failed", e.to_string()))?;
    }
    Ok(manage(&state.repo, action, &id, name.as_deref()).await?)
}

#[tauri::command]
pub async fn download_sources(asset_id: String, state: tauri::State<'_, AppState>) -> Result<Vec<DownloadSourceView>, CommandError> {
    let release: String = sqlx::query_scalar("SELECT release_id FROM release_assets WHERE id=?")
        .bind(&asset_id).fetch_one(&state.repo.pool).await.map_err(RepositoryError::from)?;
    let asset = state.repo.get_release(&release).await?.assets.into_iter()
        .find(|a| a.id == asset_id).ok_or(RepositoryError::NotFound)?;
    Ok(asset.download_sources)
}

// Deliberately separate from the settings format. Never serialize URLs, credentials or history.
#[derive(Serialize, Deserialize)]
struct Library { version: u8, groups: Vec<Group> }
#[derive(Serialize, Deserialize)]
struct Group { name: String, projects: Vec<Project> }
#[derive(Serialize, Deserialize)]
struct Project { source: SourceKind, owner: String, repo: String }

fn invalid() -> CommandError { CommandError::new("invalid_library", "Invalid Octopus project file") }
fn io_error(e: std::io::Error) -> CommandError { CommandError::new("file_error", e.to_string()) }

pub fn valid_slug(value: &str) -> bool {
    !matches!(value, "" | "." | "..") && value.chars().all(|c| c.is_alphanumeric() || matches!(c, '.' | '-' | '_'))
}

async fn merge(repo: &Repository, library: Library) -> Result<u64, CommandError> {
    if library.version != 1 { return Err(invalid()); }
    let mut tx = repo.pool.begin().await.map_err(RepositoryError::from)?;
    let mut count = 0;
    let now = Utc::now().to_rfc3339();
    for group in library.groups {
        let name = group.name.trim();
        if name.is_empty() { return Err(invalid()); }
        sqlx::query("INSERT INTO groups(id,name,sort_order,created_at,updated_at) VALUES(?,?,(SELECT COALESCE(MAX(sort_order)+1,0) FROM groups),?,?) ON CONFLICT(name) DO NOTHING")
            .bind(Uuid::new_v4().to_string()).bind(name).bind(&now).bind(&now).execute(&mut *tx).await.map_err(RepositoryError::from)?;
        let group_id: String = sqlx::query_scalar("SELECT id FROM groups WHERE name=?").bind(name).fetch_one(&mut *tx).await.map_err(RepositoryError::from)?;
        for p in group.projects {
            if !valid_slug(&p.owner) || !valid_slug(&p.repo) { return Err(invalid()); }
            count += sqlx::query("INSERT INTO projects(id,group_id,source,owner,repo,display_name,repo_url,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(source,owner,repo) DO NOTHING")
                .bind(Uuid::new_v4().to_string()).bind(&group_id).bind(p.source.as_str()).bind(&p.owner).bind(&p.repo)
                .bind(format!("{}/{}",p.owner,p.repo)).bind(p.source.repo_url(&p.owner,&p.repo)).bind(&now).bind(&now)
                .execute(&mut *tx).await.map_err(RepositoryError::from)?.rows_affected();
        }
    }
    tx.commit().await.map_err(RepositoryError::from)?;
    Ok(count)
}

#[tauri::command]
pub async fn import_projects(app: tauri::AppHandle, state: tauri::State<'_, AppState>) -> Result<Option<u64>, CommandError> {
    let Some(file) = app.dialog().file().add_filter("Octopus", &["json"]).blocking_pick_file() else { return Ok(None) };
    let path = file.into_path().map_err(|_| invalid())?;
    if tokio::fs::metadata(&path).await.map_err(io_error)?.len() > 8 * 1024 * 1024 { return Err(invalid()); }
    let data = tokio::fs::read(path).await.map_err(io_error)?;
    let library = serde_json::from_slice(&data).map_err(|_| invalid())?;
    Ok(Some(merge(&state.repo, library).await?))
}

#[tauri::command]
pub async fn export_projects(app: tauri::AppHandle, state: tauri::State<'_, AppState>) -> Result<bool, CommandError> {
    let Some(file) = app.dialog().file().add_filter("Octopus", &["json"]).set_file_name("octopus-projects.json").blocking_save_file() else { return Ok(false) };
    let path = file.into_path().map_err(|_| invalid())?;
    let groups = state.repo.list_groups().await?.into_iter().map(|g| Group {
        name:g.name, projects:g.projects.into_iter().map(|p| Project {source:p.source, owner:p.owner, repo:p.repo}).collect(),
    }).collect();
    let data = serde_json::to_vec_pretty(&Library { version:1, groups }).map_err(|_| invalid())?;
    tokio::fs::write(path, data).await.map_err(io_error)?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn import_is_atomic_and_cannot_move_existing_repositories() {
        let db = Repository::new_in_memory().await.unwrap();
        let project = |name:&str| Project { source:SourceKind::Github, owner:"a".into(), repo:name.into() };
        let file = |name:&str, projects| Library { version:1, groups:vec![Group {name:name.into(), projects}] };
        assert!(merge(&db,file("bad",vec![project("valid"),project("../bad")])).await.is_err());
        assert!(!db.list_groups().await.unwrap().iter().any(|g| g.name == "bad"));
        assert_eq!(merge(&db,file("dev",vec![project("valid")])).await.unwrap(),1);
        assert_eq!(merge(&db,file("new",vec![project("valid")])).await.unwrap(),0);
        let groups = db.list_groups().await.unwrap();
        let dev = groups.iter().find(|g| g.name=="dev").unwrap();
        assert!(manage(&db,LibraryAction::DeleteGroup,&dev.id,None).await.is_err());
        let p = &dev.projects[0];
        for tag in ["new", "old"] {
            db.upsert_release_with_assets(&p.id,&crate::providers::normalizer::normalize_tag(SourceKind::Github,tag.into())).await.unwrap();
        }
        let feed = summaries(&db).await.unwrap();
        sqlx::query("UPDATE translations SET status='retrying', blocked_reason=NULL WHERE release_id=?")
            .bind(&feed[0].id).execute(&db.pool).await.unwrap();
        recover_running_jobs(&db).await.unwrap();
        assert_eq!(timeline(&db,&p.id).await.unwrap()[0].translation.status,"failed");
        mark(&db,&[feed[0].id.clone()]).await.unwrap();
        let refreshed = summaries(&db).await.unwrap();
        assert!(refreshed[0].read && !refreshed[1].read);
        manage(&db,LibraryAction::Remove,&p.id,None).await.unwrap();
        assert!(summaries(&db).await.unwrap().is_empty());
        manage(&db,LibraryAction::DeleteGroup,&dev.id,None).await.unwrap();
    }
}
