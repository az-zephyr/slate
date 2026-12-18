-- Remove redundant card_participants.state column (running derives from processing_until lease,
-- stopped from last_outcome = 'stopped', and waiting-for-decision from pending card_decisions).

CREATE TABLE card_participants_new (
  card_id text NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  agent_id text NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  activity_text text NOT NULL DEFAULT '',
  work_dir text NULL,
  branch text NULL,
  processing_event_id text NULL,
  processing_until text NULL,
  last_outcome text NULL CHECK (
    last_outcome IS NULL OR last_outcome IN ('completed', 'no_write', 'failed', 'stopped')
  ),
  last_outcome_event_id text NULL,
  last_outcome_summary text NULL,
  updated_at text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  PRIMARY KEY (card_id, agent_id)
) STRICT;

INSERT INTO card_participants_new (
  card_id, agent_id, activity_text, work_dir, branch, processing_event_id, processing_until,
  last_outcome, last_outcome_event_id, last_outcome_summary, updated_at
)
SELECT
  card_id, agent_id, activity_text, work_dir, branch, processing_event_id, processing_until,
  last_outcome, last_outcome_event_id, last_outcome_summary, updated_at
FROM card_participants;

DROP TABLE card_participants;
ALTER TABLE card_participants_new RENAME TO card_participants;

CREATE INDEX card_participants_active ON card_participants(agent_id, processing_until);
