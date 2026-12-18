-- Add agent_retry_requested event type to card_events so human retry requests
-- record a dedicated audit & wake event without polluting card comments.

CREATE TABLE card_events_new (
  server_seq integer PRIMARY KEY,
  id text NOT NULL UNIQUE,
  project_id text NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  card_id text NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  type text NOT NULL CHECK (type IN (
    'card_created', 'comment', 'card_updated', 'status_changed',
    'output_added', 'revision_reverted', 'agent_stop_requested',
    'agent_retry_requested', 'card_clarify_requested', 'decision_created', 'decision_resolved'
  )),
  actor_kind text NOT NULL CHECK (actor_kind IN ('human', 'agent')),
  actor_id text NOT NULL,
  actor_name text NOT NULL,
  data text NOT NULL CHECK (json_valid(data)),
  created_at text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now'))
) STRICT;

INSERT INTO card_events_new (
  server_seq, id, project_id, card_id, type, actor_kind, actor_id, actor_name, data, created_at
)
SELECT
  server_seq, id, project_id, card_id, type, actor_kind, actor_id, actor_name, data, created_at
FROM card_events;

DROP TABLE card_events;
ALTER TABLE card_events_new RENAME TO card_events;

CREATE INDEX card_events_card_seq ON card_events(card_id, server_seq);
CREATE INDEX card_events_project_seq ON card_events(project_id, server_seq);
