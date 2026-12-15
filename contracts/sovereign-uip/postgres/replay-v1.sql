-- Isolated sandbox only. Apply as migration owner, then grant INSERT/SELECT to
-- a dedicated runtime role. Never grant DELETE or UPDATE to the proof writer.
CREATE TABLE sovereign_lrc_replay_v1 (
  reservation_id text PRIMARY KEY CHECK (reservation_id ~ '^uip-challenge-[a-f0-9]{64}$'),
  hello_digest text NOT NULL CHECK (hello_digest ~ '^sha256:[a-f0-9]{64}$'),
  expires_at_ms bigint NOT NULL CHECK (expires_at_ms BETWEEN 1 AND 9999999999999),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
