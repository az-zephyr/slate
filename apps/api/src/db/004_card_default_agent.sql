-- Add card-level default agent override (falls back to project default_agent_id when NULL).

ALTER TABLE cards ADD COLUMN default_agent_id text NULL;
