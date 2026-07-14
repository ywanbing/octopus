ALTER TABLE app_settings
ADD COLUMN translation_mode TEXT NOT NULL DEFAULT 'provider'
CHECK(translation_mode IN ('provider', 'ai'));

ALTER TABLE app_settings
ADD COLUMN active_ai_profile_id TEXT;

CREATE TABLE ai_translation_profiles (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    base_url TEXT NOT NULL,
    model TEXT NOT NULL,
    sort_order INTEGER NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE ai_translation_headers (
    id TEXT PRIMARY KEY,
    profile_id TEXT NOT NULL REFERENCES ai_translation_profiles(id) ON DELETE CASCADE,
    name TEXT NOT NULL COLLATE NOCASE,
    sort_order INTEGER NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(profile_id, name)
);
