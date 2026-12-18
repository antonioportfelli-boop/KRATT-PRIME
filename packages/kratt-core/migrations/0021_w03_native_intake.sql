-- Delivery attempts are durable across worker loss. Exhaustion quarantines the
-- existing outbox row. A new task or automatic resend cannot reset its counter.
ALTER TABLE drc_outbox ADD COLUMN attempts smallint NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 8);
ALTER TABLE drc_outbox ADD COLUMN dead_letter boolean NOT NULL DEFAULT false
  CHECK (NOT dead_letter OR (attempts = 8 AND event_digest IS NULL));

-- Signed observation receipts only. OMEGA owns execution records.
CREATE TABLE w03_intake_receipt (
 tenant text NOT NULL,
 nonce_id text NOT NULL,
 receipt jsonb NOT NULL CHECK (jsonb_typeof(receipt)='object' AND octet_length(receipt::text)<=8192),
 PRIMARY KEY (tenant,nonce_id),
 FOREIGN KEY (tenant,nonce_id) REFERENCES sovereign_nonce(tenant,nonce_id)
);
REVOKE ALL ON w03_intake_receipt FROM PUBLIC;
CREATE TRIGGER w03_receipt_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON w03_intake_receipt
 FOR EACH STATEMENT EXECUTE FUNCTION crf_verified_evidence_immutable();
ALTER TABLE w03_intake_receipt ENABLE ROW LEVEL SECURITY;
ALTER TABLE w03_intake_receipt FORCE ROW LEVEL SECURITY;
CREATE POLICY intake_only ON w03_intake_receipt
 USING (crf_evidence_role_can(tenant,'proof_writer'))
 WITH CHECK (crf_evidence_role_can(tenant,'proof_writer'));

CREATE FUNCTION w03_guard_attempt() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF OLD.event_digest IS NOT NULL OR OLD.dead_letter OR
    NEW.attempts <> LEAST(OLD.attempts+1,8) OR NEW.dead_letter <> (OLD.attempts=8)
 THEN RAISE EXCEPTION 'W03_DELIVERY_ATTEMPT_DENIED' USING ERRCODE='42501';
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION w03_guard_attempt() FROM PUBLIC;
CREATE TRIGGER w03_attempt_monotonic BEFORE UPDATE OF attempts,dead_letter ON drc_outbox
 FOR EACH ROW EXECUTE FUNCTION w03_guard_attempt();
