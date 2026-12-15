-- FTC-06/07/08: persist verified federation evidence without duplicating
-- OMEGA's canonical execution journal.
CREATE TABLE crf_verified_evidence (
  tenant text NOT NULL,
  nonce text NOT NULL,
  manifest_digest text NOT NULL CHECK (manifest_digest ~ '^sha256:[0-9a-f]{64}$'),
  observation_digest text NOT NULL CHECK (observation_digest ~ '^sha256:[0-9a-f]{64}$'),
  receipt_digest text NOT NULL CHECK (receipt_digest ~ '^sha256:[0-9a-f]{64}$'),
  request_digest text NOT NULL CHECK (request_digest ~ '^sha256:[0-9a-f]{64}$'),
  evidence_digest text NOT NULL CHECK (evidence_digest ~ '^sha256:[0-9a-f]{64}$'),
  source_commit text NOT NULL CHECK (source_commit ~ '^[0-9a-f]{40}$'),
  account_id text NOT NULL CHECK (account_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'),
  task_id text NOT NULL CHECK (task_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'),
  settlement_digest text NOT NULL CHECK (settlement_digest ~ '^sha256:[0-9a-f]{64}$'),
  journal_id text NOT NULL CHECK (journal_id = account_id),
  journal_sequence integer NOT NULL CHECK (journal_sequence BETWEEN 1 AND 512),
  journal_entry_hash text NOT NULL CHECK (journal_entry_hash ~ '^[0-9a-f]{64}$'),
  trust_revision bigint NOT NULL CHECK (trust_revision > 0),
  verified_at bigint NOT NULL CHECK (verified_at > 0),
  receipt jsonb NOT NULL CHECK (octet_length(receipt::text) <= 65536),
  evidence jsonb NOT NULL CHECK (octet_length(evidence::text) <= 65536),
  PRIMARY KEY (tenant, nonce),
  FOREIGN KEY (tenant, nonce) REFERENCES crf_challenge(tenant, nonce)
);

CREATE FUNCTION crf_verified_evidence_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'CRF_VERIFIED_EVIDENCE_APPEND_ONLY' USING ERRCODE = '42501';
END
$$;
CREATE TRIGGER crf_verified_evidence_no_mutation
BEFORE UPDATE OR DELETE ON crf_verified_evidence
FOR EACH ROW EXECUTE FUNCTION crf_verified_evidence_immutable();

REVOKE ALL ON crf_verified_evidence FROM PUBLIC;
REVOKE ALL ON FUNCTION crf_verified_evidence_immutable() FROM PUBLIC;
