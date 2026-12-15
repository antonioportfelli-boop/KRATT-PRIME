-- DRC transport lifecycle only; OMEGA remains the sole execution ledger.
-- Apply only in a dedicated sandbox schema. No provider or financial operations.
CREATE TABLE drc_inbox (
  account_id text NOT NULL,
  task_id text NOT NULL,
  nonce text NOT NULL,
  wire_digest text NOT NULL,
  wire text NOT NULL CHECK (octet_length(wire) BETWEEN 1 AND 65536),
  expires_at bigint NOT NULL CHECK (expires_at > 0),
  state text NOT NULL DEFAULT 'RECEIVED' CHECK (state IN ('RECEIVED','SETTLED','DELIVERED')),
  PRIMARY KEY(account_id,task_id),
  UNIQUE(account_id,nonce),
  CHECK (wire_digest ~ '^sha256:[0-9a-f]{64}$')
);
CREATE TABLE drc_outbox (
  account_id text NOT NULL,
  task_id text NOT NULL,
  event_id text NOT NULL,
  receipt_digest text NOT NULL,
  bundle_digest text NOT NULL,
  bundle jsonb NOT NULL,
  event_digest text,
  PRIMARY KEY(account_id,task_id),
  UNIQUE(account_id,event_id),
  FOREIGN KEY(account_id,task_id) REFERENCES drc_inbox(account_id,task_id),
  CHECK (receipt_digest ~ '^sha256:[0-9a-f]{64}$'),
  CHECK (bundle_digest ~ '^sha256:[0-9a-f]{64}$'),
  CHECK (event_digest IS NULL OR event_digest ~ '^sha256:[0-9a-f]{64}$')
);
