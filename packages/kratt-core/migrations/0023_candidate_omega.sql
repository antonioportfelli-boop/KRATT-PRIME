-- One private admission schema, 0005 + 0010..0013 + 0022. Never attach to
-- a runtime delivery schema. Retain old receipts. No default recovery epoch.
BEGIN;
DO $$ BEGIN
 IF to_regclass('omega_delivery_outbox') IS NOT NULL OR
    to_regclass('omega_journal_heads') IS NULL OR
    EXISTS (SELECT FROM omega_journal_heads) OR
    EXISTS (SELECT FROM pg_attribute WHERE attrelid='omega_journal_heads'::regclass AND attname='lease_required')
 THEN RAISE EXCEPTION 'PRIVATE_ADMISSION_JOURNAL_REQUIRED'; END IF;
END $$;

ALTER TABLE sovereign_nonce ADD COLUMN purpose text CHECK (purpose ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$');
-- Never infer purpose from an old opaque digest. Drain old grants before upgrade.
DO $$ BEGIN
 IF EXISTS (SELECT FROM sovereign_nonce WHERE state IN ('ISSUED','BOUND'))
 THEN RAISE EXCEPTION 'DRAIN_LEGACY_PENDING_GRANTS'; END IF;
END $$;
CREATE FUNCTION candidate_nonce_purpose() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF (TG_OP='INSERT' AND NEW.purpose IS NULL) OR
    (TG_OP='UPDATE' AND OLD.purpose IS DISTINCT FROM NEW.purpose)
 THEN RAISE EXCEPTION 'NONCE_PURPOSE_REQUIRED' USING ERRCODE='42501'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER nonce_purpose BEFORE INSERT OR UPDATE ON sovereign_nonce
 FOR EACH ROW EXECUTE FUNCTION candidate_nonce_purpose();

CREATE TABLE candidate_ledger (
 tenant text PRIMARY KEY REFERENCES candidate_admission_policy(tenant),
 journal_id text UNIQUE NOT NULL REFERENCES omega_journal_heads(journal_id),
 UNIQUE(tenant,journal_id)
);
-- A clean stop/physical restore also changes pg_postmaster_start_time().
-- Only a separately governed recovery operator can populate this table.
CREATE UNLOGGED TABLE candidate_epoch (
 tenant text PRIMARY KEY REFERENCES candidate_ledger(tenant),
 epoch bigint NOT NULL CHECK (epoch > 0),
 boot timestamptz NOT NULL,
 checkpoint_digest text NOT NULL CHECK (checkpoint_digest ~ '^sha256:[0-9a-f]{64}$'),
 lock_guard boolean NOT NULL DEFAULT false CHECK (NOT lock_guard)
);
ALTER TABLE candidate_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE candidate_epoch ENABLE ROW LEVEL SECURITY;
CREATE POLICY ledger_scope ON candidate_ledger FOR SELECT USING
 (crf_evidence_role_can(tenant,'proof_writer') OR crf_evidence_role_can(tenant,'verifier'));
CREATE POLICY epoch_scope ON candidate_epoch FOR SELECT USING
 (crf_evidence_role_can(tenant,'proof_writer') OR crf_evidence_role_can(tenant,'verifier'));
CREATE POLICY epoch_lock ON candidate_epoch FOR UPDATE USING
 (crf_evidence_role_can(tenant,'proof_writer')) WITH CHECK (false);
CREATE POLICY verifier_policy ON candidate_admission_policy FOR SELECT USING (crf_evidence_role_can(tenant,'verifier'));
CREATE POLICY verifier_nonce ON sovereign_nonce FOR SELECT USING (crf_evidence_role_can(tenant,'verifier'));

ALTER TABLE omega_journal_heads ENABLE ROW LEVEL SECURITY;
ALTER TABLE omega_journal_entries ENABLE ROW LEVEL SECURITY;
CREATE POLICY head_scope ON omega_journal_heads FOR SELECT USING
 (EXISTS (SELECT FROM candidate_ledger l WHERE l.journal_id=omega_journal_heads.journal_id));
CREATE POLICY head_move ON omega_journal_heads FOR UPDATE USING
 (EXISTS (SELECT FROM candidate_ledger l WHERE l.journal_id=omega_journal_heads.journal_id AND crf_evidence_role_can(l.tenant,'proof_writer')));
CREATE POLICY event_scope ON omega_journal_entries FOR SELECT USING
 (EXISTS (SELECT FROM candidate_ledger l WHERE l.journal_id=omega_journal_entries.journal_id));
CREATE POLICY event_write ON omega_journal_entries FOR INSERT WITH CHECK
 (kind='candidate-admitted-v1' AND value @> '{"executionAuthority":"NONE","dispatchAllowed":false,"productionAdmission":"DENY"}'
  AND EXISTS (SELECT FROM candidate_ledger l WHERE l.journal_id=omega_journal_entries.journal_id
    AND l.tenant=value->>'tenant' AND crf_evidence_role_can(l.tenant,'proof_writer')));
CREATE TRIGGER candidate_event_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON omega_journal_entries
 FOR EACH STATEMENT EXECUTE FUNCTION crf_verified_evidence_immutable();

ALTER TABLE candidate_admission ADD CONSTRAINT admission_receipt_unique UNIQUE(tenant,receipt_digest);
CREATE UNIQUE INDEX candidate_operation_unique ON candidate_admission (tenant,(receipt->>'operationId'));
CREATE UNIQUE INDEX candidate_id_unique ON candidate_admission (tenant,(receipt->>'admissionId'));
-- As in migration 0008, enqueue via trigger, keyed by journal and sequence.
-- No delivery function or dispatch state exists for these audit-only events.
CREATE TABLE candidate_omega_outbox (
 tenant text NOT NULL, journal_id text NOT NULL, sequence integer NOT NULL,
 operation_id text NOT NULL, receipt_digest text NOT NULL, event_digest text NOT NULL,
 dispatch_allowed boolean NOT NULL DEFAULT false CHECK (NOT dispatch_allowed),
 PRIMARY KEY(tenant,operation_id), UNIQUE(journal_id,sequence), UNIQUE(tenant,receipt_digest),
 FOREIGN KEY(tenant,receipt_digest) REFERENCES candidate_admission(tenant,receipt_digest),
 FOREIGN KEY(tenant,journal_id) REFERENCES candidate_ledger(tenant,journal_id),
 FOREIGN KEY(journal_id,sequence) REFERENCES omega_journal_entries(journal_id,sequence)
);
CREATE TABLE candidate_receipt_signature (
 tenant text NOT NULL, receipt_digest text NOT NULL, statement jsonb NOT NULL,
 PRIMARY KEY(tenant,receipt_digest),
 FOREIGN KEY(tenant,receipt_digest) REFERENCES candidate_admission(tenant,receipt_digest),
 CHECK (jsonb_typeof(statement)='object' AND octet_length(statement::text)<=4096 AND
   statement @> jsonb_build_object('body',jsonb_build_object('tenant',tenant,'receiptDigest',receipt_digest)))
);
REVOKE ALL ON candidate_ledger,candidate_epoch,candidate_omega_outbox,candidate_receipt_signature,
 omega_journal_heads,omega_journal_entries FROM PUBLIC;
ALTER TABLE candidate_omega_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE candidate_omega_outbox FORCE ROW LEVEL SECURITY;
ALTER TABLE candidate_receipt_signature ENABLE ROW LEVEL SECURITY;
ALTER TABLE candidate_receipt_signature FORCE ROW LEVEL SECURITY;
CREATE POLICY outbox_write ON candidate_omega_outbox FOR INSERT WITH CHECK (crf_evidence_role_can(tenant,'proof_writer'));
CREATE POLICY outbox_read ON candidate_omega_outbox FOR SELECT USING
 (crf_evidence_role_can(tenant,'proof_writer') OR crf_evidence_role_can(tenant,'verifier'));
CREATE POLICY signature_write ON candidate_receipt_signature FOR INSERT WITH CHECK (crf_evidence_role_can(tenant,'proof_writer'));
CREATE POLICY signature_read ON candidate_receipt_signature FOR SELECT USING
 (crf_evidence_role_can(tenant,'proof_writer') OR crf_evidence_role_can(tenant,'verifier'));
CREATE TRIGGER outbox_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON candidate_omega_outbox
 FOR EACH STATEMENT EXECUTE FUNCTION crf_verified_evidence_immutable();
CREATE TRIGGER signature_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON candidate_receipt_signature
 FOR EACH STATEMENT EXECUTE FUNCTION crf_verified_evidence_immutable();

CREATE FUNCTION candidate_enqueue() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r jsonb := NEW.receipt;
BEGIN
 IF NOT (r @> '{"schema":"candidate-admission-receipt-v2","executionAuthority":"NONE"}') OR
    NOT EXISTS (SELECT FROM sovereign_nonce n JOIN candidate_epoch b USING(tenant)
      JOIN candidate_ledger l USING(tenant) JOIN omega_journal_entries e USING(journal_id)
      JOIN omega_journal_heads h USING(journal_id)
      WHERE n.tenant=NEW.tenant AND n.nonce_id=NEW.nonce_id AND n.purpose='candidate.admit'
       AND n.request_id=r->>'operationId' AND e.kind='candidate-admitted-v1'
       AND e.entry_id=n.request_id AND e.sequence=h.sequence AND e.hash=h.hash
       AND e.journal_id=r->>'ledgerId' AND e.sequence=(r->>'eventSequence')::integer
       AND 'sha256:'||e.hash=r->>'eventDigest' AND b.boot=pg_postmaster_start_time()
       AND b.epoch::text=r->>'epoch' AND b.checkpoint_digest=r->>'checkpointDigest'
       AND r->>'transactionId'=pg_current_xact_id()::text
       AND e.value @> jsonb_build_object('tenant',n.tenant,'operationId',n.request_id,
        'nonceDigest',n.binding,'admissionId',r->>'admissionId','tupleDigest',r->>'tupleDigest',
        'fingerprint',r->>'fingerprint','approvalDigest',r->>'approvalDigest'))
 THEN RAISE EXCEPTION 'CANDIDATE_EVENT_REQUIRED' USING ERRCODE='42501'; END IF;
 INSERT INTO candidate_omega_outbox(tenant,journal_id,sequence,operation_id,receipt_digest,event_digest)
 VALUES(NEW.tenant,r->>'ledgerId',(r->>'eventSequence')::integer,r->>'operationId',NEW.receipt_digest,r->>'eventDigest');
 RETURN NEW;
END $$;
CREATE TRIGGER candidate_enqueue_event AFTER INSERT ON candidate_admission
 FOR EACH ROW EXECUTE FUNCTION candidate_enqueue();

CREATE FUNCTION candidate_effects_required() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS (SELECT FROM candidate_admission a JOIN candidate_omega_outbox o USING(tenant,receipt_digest)
   WHERE a.tenant=NEW.tenant AND a.nonce_id=NEW.nonce_id AND a.receipt_digest=NEW.execution_digest
     AND o.operation_id=NEW.request_id)
 THEN RAISE EXCEPTION 'CANDIDATE_EFFECTS_REQUIRED' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER candidate_inverse AFTER UPDATE ON sovereign_nonce
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
 WHEN (NEW.purpose='candidate.admit' AND NEW.state='CONSUMED') EXECUTE FUNCTION candidate_effects_required();
CREATE FUNCTION candidate_event_bound() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS (SELECT FROM candidate_omega_outbox o WHERE o.journal_id=NEW.journal_id
   AND o.sequence=NEW.sequence AND o.operation_id=NEW.entry_id AND o.event_digest='sha256:'||NEW.hash)
 THEN RAISE EXCEPTION 'ORPHAN_CANDIDATE_EVENT' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER event_inverse AFTER INSERT ON omega_journal_entries
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION candidate_event_bound();
REVOKE ALL ON FUNCTION candidate_enqueue(),candidate_event_bound(),candidate_effects_required(),candidate_nonce_purpose() FROM PUBLIC;
COMMIT;
