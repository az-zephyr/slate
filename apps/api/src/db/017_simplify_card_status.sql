-- Simplify cards.status to two human lifecycle states ('open', 'done'),
-- migrating existing 'todo' / 'doing' / 'review' rows into 'open', and add
-- 'agent_start_requested' event type to card_events for explicit agent starts.

CREATE TABLE cards_new (
  id text PRIMARY KEY,
  project_id text NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  parent_id text NULL REFERENCES cards(id) ON DELETE SET NULL,
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  body text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done')),
  priority text NOT NULL DEFAULT 'medium' CHECK (priority IN ('high', 'medium', 'low')),
  tags text NOT NULL DEFAULT '[]' CHECK (json_valid(tags) AND json_type(tags) = 'array'),
  checklist text NOT NULL DEFAULT '[]' CHECK (json_valid(checklist) AND json_type(checklist) = 'array'),
  outputs text NOT NULL DEFAULT '[]' CHECK (json_valid(outputs) AND json_type(outputs) = 'array'),
  position integer NOT NULL DEFAULT 0,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_by_kind text NOT NULL CHECK (created_by_kind IN ('human', 'agent')),
  created_by_id text NOT NULL,
  created_by_name text NOT NULL,
  archived_at text NULL,
  completed_at text NULL,
  created_at text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  updated_at text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  default_agent_id text NULL,
  color text NULL CHECK (color IS NULL OR color IN ('red', 'orange', 'yellow', 'green', 'blue', 'purple', 'gray'))
) STRICT;

INSERT INTO cards_new (
  id, project_id, parent_id, title, body, status, priority, tags, checklist, outputs,
  position, version, created_by_kind, created_by_id, created_by_name,
  archived_at, completed_at, created_at, updated_at, default_agent_id, color
)
SELECT
  id, project_id, parent_id, title, body,
  CASE WHEN status = 'done' THEN 'done' ELSE 'open' END,
  priority, tags, checklist, outputs,
  position, version, created_by_kind, created_by_id, created_by_name,
  archived_at, completed_at, created_at, updated_at, default_agent_id, color
FROM cards;

DROP TABLE cards;
ALTER TABLE cards_new RENAME TO cards;

CREATE INDEX cards_project_status ON cards(project_id, archived_at, status, position, updated_at DESC);
CREATE INDEX cards_parent ON cards(parent_id);

CREATE TABLE card_events_new (
  server_seq integer PRIMARY KEY,
  id text NOT NULL UNIQUE,
  project_id text NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  card_id text NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  type text NOT NULL CHECK (type IN (
    'card_created', 'comment', 'card_updated', 'status_changed',
    'output_added', 'revision_reverted', 'agent_start_requested', 'agent_stop_requested',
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
