-- Project-level AI assistant & AI card drafting runs.

CREATE TABLE project_assistant_runs (
  id text PRIMARY KEY,
  project_id text NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  thread_id text NOT NULL,
  agent_id text NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('card_draft', 'assistant_chat')),
  preset text NULL CHECK (preset IS NULL OR preset IN ('focus', 'risk', 'cleanup', 'summary')),
  prompt text NOT NULL CHECK (length(prompt) BETWEEN 1 AND 20000),
  options text NOT NULL DEFAULT '{}' CHECK (json_valid(options)),
  status text NOT NULL CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'cancelled')),
  activity_text text NOT NULL DEFAULT '',
  session_id text NULL,
  result text NULL CHECK (result IS NULL OR json_valid(result)),
  applied_action_ids text NOT NULL DEFAULT '[]' CHECK (json_valid(applied_action_ids)),
  error_message text NULL,
  created_at text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  updated_at text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now'))
) STRICT;

CREATE INDEX assistant_runs_project_created ON project_assistant_runs(project_id, created_at DESC);
CREATE INDEX assistant_runs_agent_status ON project_assistant_runs(agent_id, status, created_at ASC);
CREATE INDEX assistant_runs_thread ON project_assistant_runs(thread_id, created_at ASC);
