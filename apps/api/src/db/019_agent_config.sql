ALTER TABLE agents ADD COLUMN config text NOT NULL DEFAULT '{}' CHECK (json_valid(config));
