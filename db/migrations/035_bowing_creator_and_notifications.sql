-- Keep the original creator ID after member deletion so only administrators can delete the file.
ALTER TABLE bowings ADD COLUMN created_by_member_id BIGINT;
ALTER TABLE bowing_operations ADD COLUMN notified_at TIMESTAMPTZ;
UPDATE bowing_operations SET notified_at = CURRENT_TIMESTAMP WHERE state <> 'processing';
