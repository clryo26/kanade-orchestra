ALTER TABLE user_theme_preferences
    ADD COLUMN metronome_display TEXT NOT NULL DEFAULT 'radar'
    CHECK (metronome_display IN ('radar', 'scope'));
