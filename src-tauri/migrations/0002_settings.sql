CREATE TABLE app_settings (
    id INTEGER PRIMARY KEY CHECK(id = 1),
    proxy_url TEXT,
    active_translation_provider TEXT NOT NULL DEFAULT 'libretranslate',
    updated_at TEXT NOT NULL
);

INSERT INTO app_settings(id, proxy_url, active_translation_provider, updated_at)
VALUES (1, NULL, 'libretranslate', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'));

CREATE TABLE download_mirrors (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL COLLATE NOCASE UNIQUE,
    url_template TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    sort_order INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE translation_provider_settings (
    provider_id TEXT PRIMARY KEY CHECK(provider_id IN ('libretranslate','baidu','google','microsoft')),
    endpoint TEXT,
    app_id TEXT,
    project_id TEXT,
    region TEXT,
    updated_at TEXT NOT NULL
);

INSERT INTO translation_provider_settings(provider_id, endpoint, app_id, project_id, region, updated_at)
VALUES
    ('libretranslate', 'https://libretranslate.com', NULL, NULL, NULL, strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    ('baidu', NULL, NULL, NULL, NULL, strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    ('google', NULL, NULL, NULL, NULL, strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    ('microsoft', NULL, NULL, NULL, NULL, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'));
