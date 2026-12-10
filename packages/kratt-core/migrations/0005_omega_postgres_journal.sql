-- Install in a dedicated, isolated schema with an operator-owned migration role.
-- Provision journal IDs explicitly; runtime cannot create or delete journals.
CREATE TABLE IF NOT EXISTS omega_journal_heads (
  journal_id text PRIMARY KEY CHECK (journal_id ~ '^[A-Za-z0-9][A-Za-z0-9:_\.-]{0,95}$'),
  sequence integer NOT NULL DEFAULT 0 CHECK (sequence BETWEEN 0 AND 512),
  hash text NOT NULL DEFAULT repeat('0',64) CHECK (hash ~ '^[0-9a-f]{64}$')
);

CREATE TABLE IF NOT EXISTS omega_journal_entries (
  journal_id text NOT NULL REFERENCES omega_journal_heads (journal_id),
  sequence integer NOT NULL CHECK (sequence BETWEEN 1 AND 512),
  entry_id text NOT NULL CHECK (entry_id ~ '^[A-Za-z0-9:_\.-]{1,128}$'),
  kind text NOT NULL CHECK (kind ~ '^[A-Za-z0-9:_\.-]{1,128}$'),
  value jsonb NOT NULL CHECK (octet_length(value::text) <= 65536),
  previous_hash text NOT NULL CHECK (previous_hash ~ '^[0-9a-f]{64}$'),
  hash text NOT NULL CHECK (hash ~ '^[0-9a-f]{64}$'),
  PRIMARY KEY (journal_id, sequence),
  UNIQUE (journal_id, entry_id)
);
