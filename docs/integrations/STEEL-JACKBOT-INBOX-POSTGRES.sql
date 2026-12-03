CREATE TABLE IF NOT EXISTS kratt_jackbot_event_inbox (
  idempotency_key text PRIMARY KEY,
  binding_id text NOT NULL,
  connection_id text NOT NULL,
  source_ref text NOT NULL,
  event_id text NOT NULL,
  event_type text NOT NULL,
  correlation_id text NOT NULL,
  occurred_at timestamptz NOT NULL,
  payload_digest text NOT NULL CHECK (payload_digest ~ '^sha256:[0-9a-f]{64}$'),
  source_evidence_ref text NOT NULL,
  received_at timestamptz NOT NULL,
  evidence_ref text NOT NULL UNIQUE,
  UNIQUE (binding_id, event_id)
);

CREATE INDEX IF NOT EXISTS kratt_jackbot_event_inbox_received_at_idx
  ON kratt_jackbot_event_inbox (received_at DESC);

CREATE INDEX IF NOT EXISTS kratt_jackbot_event_inbox_source_idx
  ON kratt_jackbot_event_inbox (source_ref, occurred_at DESC);
