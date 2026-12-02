-- Input attachments for cards and AI card drafting (two-stage upload then bind).

CREATE TABLE card_attachments (
  id text PRIMARY KEY,
  project_id text NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  card_id text NULL REFERENCES cards(id) ON DELETE CASCADE,
  filename text NOT NULL CHECK (length(filename) BETWEEN 1 AND 255),
  mime_type text NOT NULL CHECK (length(mime_type) BETWEEN 1 AND 128),
  kind text NOT NULL CHECK (kind IN ('image', 'file')),
  size_bytes integer NOT NULL CHECK (size_bytes >= 0),
  storage_path text NOT NULL,
  uploaded_by_kind text NOT NULL CHECK (uploaded_by_kind IN ('human', 'agent')),
  uploaded_by_name text NOT NULL,
  created_at text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now'))
) STRICT;

CREATE INDEX card_attachments_card_created ON card_attachments(card_id, created_at ASC)
  WHERE card_id IS NOT NULL;
CREATE INDEX card_attachments_orphan ON card_attachments(created_at ASC)
  WHERE card_id IS NULL;

ALTER TABLE project_assistant_runs
  ADD COLUMN attachment_ids text NOT NULL DEFAULT '[]'
  CHECK (json_valid(attachment_ids) AND json_type(attachment_ids) = 'array');
