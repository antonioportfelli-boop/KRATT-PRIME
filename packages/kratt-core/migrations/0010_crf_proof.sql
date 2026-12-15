-- Federation proof metadata only; OMEGA remains the execution ledger.
-- Apply as migration owner; runtime role must not own these tables.
CREATE TABLE crf_release_floor (
  tenant text PRIMARY KEY,
  revision bigint NOT NULL CHECK (revision > 0),
  manifest_digest text NOT NULL CHECK (manifest_digest ~ '^sha256:[0-9a-f]{64}$')
);
CREATE TABLE crf_challenge (
  tenant text NOT NULL REFERENCES crf_release_floor(tenant),
  nonce text NOT NULL CHECK (nonce ~ '^[0-9a-f]{64}$'),
  revision bigint NOT NULL CHECK (revision > 0),
  manifest_digest text NOT NULL CHECK (manifest_digest ~ '^sha256:[0-9a-f]{64}$'),
  source text NOT NULL,
  destination text NOT NULL,
  issued_at bigint NOT NULL,
  expires_at bigint NOT NULL CHECK (expires_at > issued_at),
  consumed_at bigint,
  observation_digest text CHECK (observation_digest ~ '^sha256:[0-9a-f]{64}$'),
  receipt_digest text CHECK (receipt_digest ~ '^sha256:[0-9a-f]{64}$'),
  PRIMARY KEY (tenant, nonce),
  CHECK ((consumed_at IS NULL AND observation_digest IS NULL AND receipt_digest IS NULL)
     OR (consumed_at IS NOT NULL AND consumed_at >= issued_at AND consumed_at < expires_at AND observation_digest IS NOT NULL AND receipt_digest IS NOT NULL))
);
