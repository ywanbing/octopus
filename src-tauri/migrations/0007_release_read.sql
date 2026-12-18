ALTER TABLE releases ADD COLUMN is_read INTEGER NOT NULL DEFAULT 0 CHECK (is_read IN (0,1));
-- Existing history should not generate hundreds of new unread badges on upgrade.
UPDATE releases SET is_read = 1 WHERE id NOT IN (
    SELECT latest_release_id FROM projects WHERE latest_release_id IS NOT NULL
);
