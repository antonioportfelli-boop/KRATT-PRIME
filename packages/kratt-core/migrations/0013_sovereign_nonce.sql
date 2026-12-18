-- Apply after 0012 in the same private schema. No credential or role provisioning.
-- Keep terminal rows as replay tombstones. The signed statement stays off-database.
CREATE TABLE sovereign_nonce (
  tenant text NOT NULL CHECK (tenant ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'),
  nonce_id text NOT NULL CHECK (nonce_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'),
  request_id text NOT NULL CHECK (request_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'),
  challenge text NOT NULL CHECK (challenge ~ '^[0-9a-f]{64}$'),
  binding text NOT NULL CHECK (binding ~ '^sha256:[0-9a-f]{64}$'),
  issued_ms bigint NOT NULL CHECK (issued_ms >= 0),
  expires_ms bigint NOT NULL CHECK (expires_ms > issued_ms AND expires_ms-issued_ms <= 300000),
  state text NOT NULL CHECK (state IN ('ISSUED','BOUND','CONSUMED','EXPIRED','REVOKED')),
  consumed_ms bigint,
  execution_digest text CHECK (execution_digest ~ '^sha256:[0-9a-f]{64}$'),
  PRIMARY KEY (tenant,nonce_id),
  UNIQUE (tenant,request_id),
  UNIQUE (tenant,challenge),
  UNIQUE (tenant,execution_digest),
  CHECK ((state='CONSUMED' AND execution_digest IS NOT NULL AND consumed_ms IS NOT NULL
          AND consumed_ms>=issued_ms AND consumed_ms<expires_ms)
      OR (state<>'CONSUMED' AND execution_digest IS NULL AND consumed_ms IS NULL))
);
REVOKE ALL ON sovereign_nonce FROM PUBLIC;
ALTER TABLE sovereign_nonce ENABLE ROW LEVEL SECURITY;
ALTER TABLE sovereign_nonce FORCE ROW LEVEL SECURITY;
CREATE POLICY nonce_writer ON sovereign_nonce
  USING (crf_evidence_role_can(tenant,'proof_writer'))
  WITH CHECK (crf_evidence_role_can(tenant,'proof_writer'));

CREATE FUNCTION sovereign_nonce_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='INSERT' AND NEW.state='ISSUED' THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' AND
    (OLD.tenant,OLD.nonce_id,OLD.request_id,OLD.challenge,OLD.binding,OLD.issued_ms,OLD.expires_ms)
    IS NOT DISTINCT FROM
    (NEW.tenant,NEW.nonce_id,NEW.request_id,NEW.challenge,NEW.binding,NEW.issued_ms,NEW.expires_ms)
    AND ((OLD.state='ISSUED' AND NEW.state='BOUND')
      OR (OLD.state='BOUND' AND NEW.state='CONSUMED')
      OR (OLD.state IN ('ISSUED','BOUND') AND NEW.state IN ('REVOKED','EXPIRED')))
  THEN RETURN NEW; END IF;
  RAISE EXCEPTION 'NONCE_TRANSITION_DENIED' USING ERRCODE='42501';
END
$$;
REVOKE ALL ON FUNCTION sovereign_nonce_transition() FROM PUBLIC;
CREATE TRIGGER nonce_changes BEFORE INSERT OR UPDATE OR DELETE ON sovereign_nonce
  FOR EACH ROW EXECUTE FUNCTION sovereign_nonce_transition();
CREATE TRIGGER nonce_no_truncate BEFORE TRUNCATE ON sovereign_nonce
  FOR EACH STATEMENT EXECUTE FUNCTION sovereign_nonce_transition();
