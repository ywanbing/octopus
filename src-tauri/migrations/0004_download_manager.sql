ALTER TABLE app_settings ADD COLUMN download_directory TEXT;

CREATE TABLE download_tasks (
    id TEXT PRIMARY KEY,
    asset_id TEXT NOT NULL,
    project_name TEXT NOT NULL,
    release_tag TEXT NOT NULL,
    file_name TEXT NOT NULL,
    source_id TEXT NOT NULL,
    source_kind TEXT NOT NULL CHECK(source_kind IN ('original', 'mirror')),
    source_name TEXT,
    resolved_url TEXT NOT NULL,
    destination_path TEXT NOT NULL,
    temporary_path TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN (
        'queued', 'downloading', 'paused', 'completed',
        'failed', 'canceled', 'interrupted'
    )),
    bytes_written INTEGER NOT NULL DEFAULT 0 CHECK(bytes_written >= 0),
    total_bytes INTEGER CHECK(total_bytes IS NULL OR total_bytes >= 0),
    error_code TEXT,
    error_message TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    completed_at TEXT
);

CREATE INDEX idx_download_tasks_created_at
    ON download_tasks(created_at DESC, id DESC);
CREATE INDEX idx_download_tasks_status
    ON download_tasks(status);
