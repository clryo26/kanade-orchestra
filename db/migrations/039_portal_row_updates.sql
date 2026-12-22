CREATE TABLE IF NOT EXISTS portal_row_updates (
    organization_id TEXT NOT NULL,
    collection_name TEXT NOT NULL CHECK (collection_name IN (
        'schedules','practice_instructions','performance_day_infos','members',
        'events','date_adjustments','drive_files','sheet_library')),
    row_id TEXT NOT NULL,
    actor_key TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (organization_id, collection_name, row_id, actor_key)
);
CREATE INDEX IF NOT EXISTS portal_row_updates_recent
    ON portal_row_updates (organization_id, updated_at);
