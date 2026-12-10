ALTER TABLE omega_journal_heads
  ADD COLUMN lease_required boolean NOT NULL DEFAULT false,
  ADD COLUMN lease_epoch bigint NOT NULL DEFAULT 0 CHECK (lease_epoch >= 0),
  ADD COLUMN lease_owner text,
  ADD COLUMN lease_until timestamptz,
  ADD CONSTRAINT omega_lease_shape CHECK (
    (lease_owner IS NULL AND lease_until IS NULL) OR
    (lease_required AND lease_epoch > 0 AND lease_owner IS NOT NULL AND lease_until IS NOT NULL)
  );

-- Deferred to COMMIT so a transaction that outlives the lease cannot publish
-- its state. The writer and lease manager serialize on the same head row.
-- These local transaction settings carry a fence, not a secret or DB identity.
CREATE FUNCTION omega_guard_lease_write() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path FROM CURRENT AS $$
DECLARE h omega_journal_heads%ROWTYPE;
BEGIN
  SELECT * INTO STRICT h FROM omega_journal_heads WHERE journal_id = NEW.journal_id FOR UPDATE;
  IF h.lease_required AND (
    h.lease_owner IS NULL OR
    h.lease_until <= clock_timestamp() OR
    h.lease_owner IS DISTINCT FROM current_setting('omega.fence_owner', true) OR
    h.lease_epoch::text IS DISTINCT FROM current_setting('omega.fence_epoch', true)
  ) THEN
    RAISE EXCEPTION 'OMEGA_LEASE_FENCE_REQUIRED' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;
CREATE CONSTRAINT TRIGGER omega_entry_lease_guard
  AFTER INSERT ON omega_journal_entries DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION omega_guard_lease_write();
CREATE CONSTRAINT TRIGGER omega_head_lease_guard
  AFTER UPDATE OF sequence, hash ON omega_journal_heads DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION omega_guard_lease_write();
