CREATE TABLE IF NOT EXISTS groups (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_groups_name ON groups(name);

CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    source TEXT NOT NULL CHECK(source IN ('github','gitee')),
    owner TEXT NOT NULL,
    repo TEXT NOT NULL,
    display_name TEXT NOT NULL,
    repo_url TEXT NOT NULL,
    description TEXT,
    latest_release_id TEXT,
    sync_enabled INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(source, owner, repo)
);

CREATE TABLE IF NOT EXISTS releases (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    source TEXT NOT NULL CHECK(source IN ('github','gitee')),
    external_id TEXT NOT NULL,
    tag_name TEXT NOT NULL,
    title TEXT,
    original_body TEXT NOT NULL,
    original_body_format TEXT NOT NULL DEFAULT 'markdown',
    published_at TEXT,
    source_url TEXT,
    author_name TEXT,
    is_draft INTEGER NOT NULL DEFAULT 0,
    is_prerelease INTEGER NOT NULL DEFAULT 0,
    checksum TEXT NOT NULL,
    metadata_json TEXT NOT NULL DEFAULT '{}',
    fetched_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(project_id, tag_name)
);

CREATE TABLE IF NOT EXISTS release_assets (
    id TEXT PRIMARY KEY,
    release_id TEXT NOT NULL REFERENCES releases(id) ON DELETE CASCADE,
    external_id TEXT NOT NULL,
    name TEXT NOT NULL,
    download_url TEXT NOT NULL,
    content_type TEXT,
    size_bytes INTEGER,
    download_count INTEGER,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(release_id, external_id)
);

CREATE TABLE IF NOT EXISTS translations (
    id TEXT PRIMARY KEY,
    release_id TEXT NOT NULL REFERENCES releases(id) ON DELETE CASCADE,
    language TEXT NOT NULL DEFAULT 'zh-CN',
    provider_id TEXT NOT NULL DEFAULT 'unconfigured',
    source_hash TEXT NOT NULL,
    translated_title TEXT,
    translated_body TEXT,
    translated_summary TEXT,
    status TEXT NOT NULL CHECK(status IN ('ready','blocked','retrying','failed','stale')),
    blocked_reason TEXT,
    error_message TEXT,
    attempt_count INTEGER NOT NULL DEFAULT 0,
    next_retry_at TEXT,
    translated_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(release_id, language)
);

CREATE TABLE IF NOT EXISTS sync_state (
    id TEXT PRIMARY KEY,
    entity_type TEXT NOT NULL CHECK(entity_type IN ('project','release','translation')),
    entity_id TEXT NOT NULL,
    source TEXT NOT NULL CHECK(source IN ('github','gitee','local')),
    status TEXT NOT NULL CHECK(status IN ('idle','syncing','ready','retrying','blocked','failed')),
    etag TEXT,
    last_modified TEXT,
    last_http_status INTEGER,
    attempt_count INTEGER NOT NULL DEFAULT 0,
    last_success_at TEXT,
    last_failure_at TEXT,
    next_retry_at TEXT,
    error_kind TEXT,
    error_message TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(entity_type, entity_id)
);
