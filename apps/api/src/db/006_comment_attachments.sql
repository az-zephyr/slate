-- Link attachments posted inside card comments to their card_events row.

ALTER TABLE card_attachments
  ADD COLUMN event_id text NULL REFERENCES card_events(id) ON DELETE CASCADE;

CREATE INDEX card_attachments_event_created ON card_attachments(event_id, created_at ASC)
  WHERE event_id IS NOT NULL;
