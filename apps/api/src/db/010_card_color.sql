-- Add optional preset color attribute to cards (NULL means default pure-white card).

ALTER TABLE cards ADD COLUMN color text NULL
  CHECK (color IS NULL OR color IN ('red', 'orange', 'yellow', 'green', 'blue', 'purple', 'gray'));
