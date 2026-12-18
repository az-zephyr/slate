-- Relax hardcoded driver enum CHECK constraints on agents and card_agent_runs
-- to a safe lowercase slug check so @slate/contracts remains the single source
-- of truth for supported driver IDs without requiring table rebuilds per driver.

CREATE TABLE agents_new (
  id text PRIMARY KEY,
  project_id text NULL REFERENCES projects(id) ON DELETE SET NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  driver text NOT NULL CHECK (
    length(driver) BETWEEN 1 AND 64
    AND driver GLOB '[a-z0-9]*'
    AND driver NOT GLOB '*[^a-z0-9_-]*'
  ),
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

INSERT INTO agents_new (
  id, project_id, name, driver, auth_mode, token_hash, enabled,
  host_label, adapter_instance_id, last_heartbeat_at, sse_connected,
  last_event_cursor, login_state, login_message, login_reported_at, created_at
)
SELECT
  id, project_id, name, driver, auth_mode, token_hash, enabled,
  host_label, adapter_instance_id, last_heartbeat_at, sse_connected,
  last_event_cursor, login_state, login_message, login_reported_at, created_at
FROM agents;

DROP TABLE agents;
ALTER TABLE agents_new RENAME TO agents;

CREATE TABLE card_agent_runs_new (
  id text PRIMARY KEY,
  project_id text NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  card_id text NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  agent_id text NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  agent_name text NOT NULL,
  driver text NOT NULL CHECK (
    length(driver) BETWEEN 1 AND 64
    AND driver GLOB '[a-z0-9]*'
    AND driver NOT GLOB '*[^a-z0-9_-]*'
  ),
  trigger_event_id text NULL,
  status text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'completed', 'no_write', 'failed', 'stopped')),
  work_dir text NULL,
  branch text NULL,
  summary text NULL,
  steps text NOT NULL DEFAULT '[]' CHECK (json_valid(steps)),
  step_count integer NOT NULL DEFAULT 0 CHECK (step_count >= 0),
  started_at text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  finished_at text NULL,
  updated_at text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now'))
) STRICT;

INSERT INTO card_agent_runs_new (
  id, project_id, card_id, agent_id, agent_name, driver, trigger_event_id,
  status, work_dir, branch, summary, steps, step_count,
  started_at, finished_at, updated_at
)
SELECT
  id, project_id, card_id, agent_id, agent_name, driver, trigger_event_id,
  status, work_dir, branch, summary, steps, step_count,
  started_at, finished_at, updated_at
FROM card_agent_runs;

DROP TABLE card_agent_runs;
ALTER TABLE card_agent_runs_new RENAME TO card_agent_runs;

CREATE INDEX card_agent_runs_card_started ON card_agent_runs(card_id, started_at DESC);
CREATE INDEX card_agent_runs_card_agent_status ON card_agent_runs(card_id, agent_id, status);
