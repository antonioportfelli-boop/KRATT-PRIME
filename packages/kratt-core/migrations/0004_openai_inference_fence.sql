BEGIN;

-- One trace UUID is also the permanent fence for this unique logical outbox item.
-- Historical rows and other providers have no inference metadata.
ALTER TABLE kratt_dispatch_outbox
  ADD COLUMN IF NOT EXISTS inference_client_request_id uuid,
  ADD COLUMN IF NOT EXISTS inference_claim_lease text,
  ADD COLUMN IF NOT EXISTS inference_reservation_ref text,
  ADD COLUMN IF NOT EXISTS inference_request_digest text,
  ADD COLUMN IF NOT EXISTS inference_price_ref text,
  ADD COLUMN IF NOT EXISTS inference_authorization_ref text,
  ADD COLUMN IF NOT EXISTS inference_account_ref text,
  ADD COLUMN IF NOT EXISTS inference_claimed_at timestamptz,
  ADD COLUMN IF NOT EXISTS inference_state text,
  ADD COLUMN IF NOT EXISTS inference_provider_request_id text,
  ADD COLUMN IF NOT EXISTS inference_receipt_digest text,
  ADD COLUMN IF NOT EXISTS inference_audit_digest text,
  ADD COLUMN IF NOT EXISTS inference_reconciliation_ref text;

CREATE UNIQUE INDEX IF NOT EXISTS kratt_outbox_openai_trace
  ON kratt_dispatch_outbox (inference_client_request_id) WHERE inference_client_request_id IS NOT NULL;

CREATE OR REPLACE FUNCTION kratt_guard_inference_attempt() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.inference_client_request_id IS NOT NULL THEN RAISE EXCEPTION 'INFERENCE_FENCE_PERMANENT'; END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.inference_client_request_id IS NOT NULL THEN
    IF ROW(NEW.inference_client_request_id, NEW.inference_claim_lease, NEW.inference_reservation_ref,
           NEW.inference_request_digest, NEW.inference_price_ref, NEW.inference_authorization_ref,
           NEW.inference_account_ref, NEW.inference_claimed_at, NEW.idempotency_key, NEW.outbox_id, NEW.provider, NEW.correlation_id, NEW.payload)
       IS DISTINCT FROM
       ROW(OLD.inference_client_request_id, OLD.inference_claim_lease, OLD.inference_reservation_ref,
           OLD.inference_request_digest, OLD.inference_price_ref, OLD.inference_authorization_ref,
           OLD.inference_account_ref, OLD.inference_claimed_at, OLD.idempotency_key, OLD.outbox_id, OLD.provider, OLD.correlation_id, OLD.payload)
       OR (NEW.inference_state IS DISTINCT FROM OLD.inference_state AND
           NOT (OLD.inference_state = 'CLAIMED' AND NEW.inference_state IN ('VERIFIED','UNCERTAIN','SETTLEMENT_ANOMALY')
             OR OLD.inference_state IN ('UNCERTAIN','SETTLEMENT_ANOMALY') AND
                NEW.inference_state IN ('VERIFIED','RELEASED_NO_CHARGE') AND NEW.inference_reconciliation_ref IS NOT NULL))
       OR (OLD.inference_receipt_digest IS NOT NULL AND NEW.inference_receipt_digest IS DISTINCT FROM OLD.inference_receipt_digest)
       OR (OLD.inference_audit_digest IS NOT NULL AND NEW.inference_audit_digest IS DISTINCT FROM OLD.inference_audit_digest)
    THEN RAISE EXCEPTION 'INFERENCE_FENCE_PERMANENT'; END IF;
  END IF;
  IF NEW.inference_client_request_id IS NOT NULL AND
     (NEW.provider <> 'openai' OR NEW.inference_state IS NULL OR
      NEW.inference_state NOT IN ('CLAIMED','VERIFIED','UNCERTAIN','SETTLEMENT_ANOMALY','RELEASED_NO_CHARGE') OR
      NEW.inference_claim_lease IS NULL OR NEW.inference_claimed_at IS NULL OR
      NEW.inference_reservation_ref IS NULL OR NEW.inference_request_digest IS NULL OR
      NEW.inference_authorization_ref IS NULL OR NEW.inference_price_ref IS NULL OR NEW.inference_account_ref IS NULL)
  THEN RAISE EXCEPTION 'INFERENCE_BINDING_INCOMPLETE'; END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS kratt_outbox_inference_guard ON kratt_dispatch_outbox;
CREATE TRIGGER kratt_outbox_inference_guard BEFORE INSERT OR UPDATE OR DELETE ON kratt_dispatch_outbox
  FOR EACH ROW EXECUTE FUNCTION kratt_guard_inference_attempt();

-- Generic workers cannot mark a fenced attempt DONE independently of its receipt.
-- The shared finish function and the inference update run in the same transaction.
CREATE OR REPLACE FUNCTION kratt_check_inference_completion() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM kratt_dispatch_outbox WHERE outbox_id=NEW.outbox_id AND status='DONE'
             AND (inference_state NOT IN ('VERIFIED','RELEASED_NO_CHARGE') OR
                  inference_receipt_digest IS NULL OR inference_audit_digest IS NULL))
  THEN RAISE EXCEPTION 'INFERENCE_COMPLETION_RECEIPT_REQUIRED'; END IF;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS kratt_outbox_inference_completion ON kratt_dispatch_outbox;
CREATE CONSTRAINT TRIGGER kratt_outbox_inference_completion AFTER INSERT OR UPDATE ON kratt_dispatch_outbox
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (NEW.status='DONE' AND NEW.inference_client_request_id IS NOT NULL)
  EXECUTE FUNCTION kratt_check_inference_completion();

COMMIT;
