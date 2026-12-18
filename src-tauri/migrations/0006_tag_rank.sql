ALTER TABLE releases ADD COLUMN tag_rank INTEGER;
CREATE INDEX idx_release_timeline ON releases(project_id, published_at DESC, tag_rank, updated_at DESC, id DESC);
