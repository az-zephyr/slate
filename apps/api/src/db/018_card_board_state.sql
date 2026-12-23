-- Persist per-view card wall placements and human read cursor for agent comments in SQLite.

ALTER TABLE cards ADD COLUMN wall_placements text NOT NULL DEFAULT '{}'
  CHECK (json_valid(wall_placements) AND json_type(wall_placements) = 'object');

ALTER TABLE cards ADD COLUMN human_read_seq integer NOT NULL DEFAULT 0
  CHECK (human_read_seq >= 0);

UPDATE cards
SET human_read_seq = COALESCE(
  (SELECT MAX(server_seq) FROM card_events WHERE card_id = cards.id AND type = 'comment' AND actor_kind = 'agent'),
  0
);
