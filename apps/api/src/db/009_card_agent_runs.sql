-- Structured agent execution runs and step timelines per card for live progress and historical replay.

CREATE TABLE card_agent_runs (
  id text PRIMARY KEY,
  project_id text NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  card_id text NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  agent_id text NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  agent_name text NOT NULL,
  driver text NOT NULL CHECK (driver IN ('codex', 'claude-code', 'antigravity')),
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

CREATE INDEX card_agent_runs_card_started ON card_agent_runs(card_id, started_at DESC);
CREATE INDEX card_agent_runs_card_agent_status ON card_agent_runs(card_id, agent_id, status);
