pub mod models;
pub mod repository;

use repository::Repository;

pub async fn init(app: &tauri::AppHandle) -> Result<Repository, repository::RepositoryError> {
    Repository::new_app_data(app).await
}
