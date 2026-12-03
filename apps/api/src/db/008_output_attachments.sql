-- Link managed output files (Markdown reports, generated images/artifacts) to their output ID on a card.

ALTER TABLE card_attachments
  ADD COLUMN output_id text NULL;

CREATE INDEX card_attachments_output ON card_attachments(card_id, output_id)
  WHERE output_id IS NOT NULL;
