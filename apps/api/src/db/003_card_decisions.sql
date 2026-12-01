-- Structured human-in-the-loop decisions asked by Agents during card execution.

CREATE TABLE card_decisions (
  id text PRIMARY KEY,
  project_id text NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  card_id text NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  agent_id text NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  question text NOT NULL CHECK (length(question) BETWEEN 1 AND 2000),
  context text NULL,
  options text NOT NULL DEFAULT '[]' CHECK (json_valid(options)),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'resolved', 'dismissed')),
  selected_option_id text NULL,
  selected_option_label text NULL,
  response_note text NULL,
  created_at text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  resolved_at text NULL
) STRICT;

CREATE INDEX card_decisions_card_status ON card_decisions(card_id, status, created_at DESC);
CREATE INDEX card_decisions_project_status ON card_decisions(project_id, status);
