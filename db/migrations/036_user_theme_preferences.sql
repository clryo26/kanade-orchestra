CREATE TABLE IF NOT EXISTS user_theme_preferences (
    organization_id TEXT NOT NULL,
    principal_key TEXT NOT NULL,
    theme TEXT NOT NULL CHECK (theme IN ('normal', 'eva')),
    PRIMARY KEY (organization_id, principal_key)
);
