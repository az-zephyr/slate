-- V2 clean-slate schema: local human + multi-CLI agent collaborative kanban.

CREATE TABLE projects (
  id text PRIMARY KEY,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  description text NOT NULL DEFAULT '',
  root_path text NOT NULL DEFAULT '',
  default_agent_id text NULL,
  parallel_mode text NOT NULL DEFAULT 'auto' CHECK (parallel_mode IN ('auto', 'worktree', 'isolated_dir', 'shared')),
  created_at text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now'))
) STRICT;

CREATE TABLE agents (
  id text PRIMARY KEY,
  project_id text NULL REFERENCES projects(id) ON DELETE SET NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  driver text NOT NULL CHECK (driver IN ('codex', 'claude-code', 'antigravity')),
  auth_mode text NOT NULL DEFAULT 'local_session' CHECK (auth_mode IN ('device_flow', 'local_session', 'api_key', 'none')),
  token_hash text NOT NULL UNIQUE,
  enabled integer NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  host_label text NULL,
  adapter_instance_id text NULL,
  last_heartbeat_at text NULL,
  sse_connected integer NOT NULL DEFAULT 0 CHECK (sse_connected IN (0, 1)),
  last_event_cursor text NULL,
  login_state text NOT NULL DEFAULT 'unknown' CHECK (login_state IN ('unknown', 'logged_in', 'logged_out', 'expired', 'error')),
  login_message text NULL,
  login_reported_at text NULL,
  created_at text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now'))
) STRICT;

CREATE TABLE agent_login_requests (
  id text PRIMARY KEY,
  agent_id text NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  status text NOT NULL CHECK (status IN ('pending', 'starting', 'waiting_user', 'succeeded', 'failed', 'cancelled', 'expired')),
  verification_uri text NULL,
  user_code text NULL,
  expires_at text NOT NULL,
  message text NULL,
  created_at text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  updated_at text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now'))
) STRICT;

CREATE UNIQUE INDEX agent_login_one_active ON agent_login_requests(agent_id)
  WHERE status IN ('pending', 'starting', 'waiting_user');
CREATE INDEX agent_login_latest ON agent_login_requests(agent_id, updated_at DESC);

CREATE TABLE cards (
  id text PRIMARY KEY,
  project_id text NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  parent_id text NULL REFERENCES cards(id) ON DELETE SET NULL,
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  body text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'todo' CHECK (status IN ('todo', 'doing', 'review', 'done')),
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
  updated_at text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now'))
) STRICT;

CREATE INDEX cards_project_status ON cards(project_id, archived_at, status, position, updated_at DESC);
CREATE INDEX cards_parent ON cards(parent_id);

CREATE TABLE card_revisions (
  id text PRIMARY KEY,
  card_id text NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  version integer NOT NULL,
  actor_kind text NOT NULL CHECK (actor_kind IN ('human', 'agent')),
  actor_id text NOT NULL,
  actor_name text NOT NULL,
  summary text NOT NULL,
  before_snapshot text NOT NULL CHECK (json_valid(before_snapshot)),
  after_snapshot text NOT NULL CHECK (json_valid(after_snapshot)),
  created_at text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now'))
) STRICT;

CREATE INDEX card_revisions_card ON card_revisions(card_id, version DESC);

CREATE TABLE card_participants (
  card_id text NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  agent_id text NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  state text NOT NULL DEFAULT 'idle' CHECK (state IN ('idle', 'running', 'paused')),
  activity_text text NOT NULL DEFAULT '',
  work_dir text NULL,
  branch text NULL,
  processing_event_id text NULL,
  processing_until text NULL,
  updated_at text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  PRIMARY KEY (card_id, agent_id)
) STRICT;

CREATE INDEX card_participants_active ON card_participants(agent_id, processing_until);

CREATE TABLE event_counter (
  id integer PRIMARY KEY CHECK (id = 1),
  value integer NOT NULL DEFAULT 0
) STRICT;

INSERT INTO event_counter(id, value) VALUES (1, 0);

CREATE TABLE card_events (
  server_seq integer PRIMARY KEY,
  id text NOT NULL UNIQUE,
  project_id text NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  card_id text NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  type text NOT NULL CHECK (type IN (
    'card_created', 'comment', 'card_updated', 'status_changed',
    'output_added', 'revision_reverted', 'agent_stop_requested'
  )),
  actor_kind text NOT NULL CHECK (actor_kind IN ('human', 'agent')),
  actor_id text NOT NULL,
  actor_name text NOT NULL,
  data text NOT NULL CHECK (json_valid(data)),
  created_at text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now'))
) STRICT;

CREATE INDEX card_events_card_seq ON card_events(card_id, server_seq);
CREATE INDEX card_events_project_seq ON card_events(project_id, server_seq);
