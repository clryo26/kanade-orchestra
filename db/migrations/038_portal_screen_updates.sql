CREATE TABLE IF NOT EXISTS portal_screen_updates (
    organization_id TEXT NOT NULL,
    screen_key TEXT NOT NULL CHECK (screen_key IN (
        'member-schedule',
        'member-practice-instruction',
        'member-recording',
        'member-part-info',
        'member-performance-day',
        'member-sheet',
        'member-intro',
        'member-event',
        'member-date-adjustment'
    )),
    actor_key TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (organization_id, screen_key, actor_key)
);

CREATE TABLE IF NOT EXISTS portal_screen_views (
    organization_id TEXT NOT NULL,
    principal_key TEXT NOT NULL,
    screen_key TEXT NOT NULL CHECK (screen_key IN (
        'member-schedule',
        'member-practice-instruction',
        'member-recording',
        'member-part-info',
        'member-performance-day',
        'member-sheet',
        'member-intro',
        'member-event',
        'member-date-adjustment'
    )),
    last_opened_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (organization_id, principal_key, screen_key)
);
