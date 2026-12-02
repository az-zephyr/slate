-- Persist the latest run outcome per card participant for drawer and comment status badges.
ALTER TABLE card_participants ADD COLUMN last_outcome text NULL CHECK (
  last_outcome IS NULL OR last_outcome IN ('completed', 'no_write', 'failed', 'stopped')
);
ALTER TABLE card_participants ADD COLUMN last_outcome_event_id text NULL;
ALTER TABLE card_participants ADD COLUMN last_outcome_summary text NULL;
