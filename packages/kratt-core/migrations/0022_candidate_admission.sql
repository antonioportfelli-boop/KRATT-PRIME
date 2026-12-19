-- Private CRF schema, after 0010..0013. The authority owner provisions the
-- current tenant policy separately. No default enrollment or role grants.
CREATE TABLE candidate_admission_policy (
  tenant text PRIMARY KEY CHECK (tenant ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'),
  revision bigint NOT NULL CHECK (revision > 0),
  policy_digest text NOT NULL CHECK (policy_digest ~ '^sha256:[0-9a-f]{64}$'),
  registry_revision bigint NOT NULL CHECK (registry_revision > 0),
  registry_digest text NOT NULL CHECK (registry_digest ~ '^sha256:[0-9a-f]{64}$'),
  trust_revision bigint NOT NULL CHECK (trust_revision > 0),
  -- Column privilege for SELECT FOR SHARE. No actual write is permitted.
  lock_guard boolean NOT NULL DEFAULT false CHECK (NOT lock_guard)
);
CREATE FUNCTION candidate_policy_forward() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='UPDATE' AND NEW.tenant=OLD.tenant AND NEW.revision>OLD.revision
    AND NEW.trust_revision>=OLD.trust_revision AND NEW.registry_revision>=OLD.registry_revision
    AND (NEW.registry_revision>OLD.registry_revision OR NEW.registry_digest=OLD.registry_digest)
    AND NEW.policy_digest<>OLD.policy_digest THEN RETURN NEW; END IF;
 RAISE EXCEPTION 'CANDIDATE_POLICY_ROLLBACK' USING ERRCODE='42501';
END
$$;
REVOKE ALL ON FUNCTION candidate_policy_forward() FROM PUBLIC;
CREATE TRIGGER policy_forward BEFORE UPDATE OR DELETE ON candidate_admission_policy
 FOR EACH ROW EXECUTE FUNCTION candidate_policy_forward();
CREATE TRIGGER policy_no_truncate BEFORE TRUNCATE ON candidate_admission_policy
 FOR EACH STATEMENT EXECUTE FUNCTION crf_verified_evidence_immutable();

CREATE TABLE candidate_admission (
  tenant text NOT NULL,
  nonce_id text NOT NULL,
  candidate_id text NOT NULL CHECK (candidate_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'),
  candidate_version integer NOT NULL CHECK (candidate_version BETWEEN 1 AND 65535),
  manifest_digest text NOT NULL CHECK (manifest_digest ~ '^sha256:[0-9a-f]{64}$'),
  receipt_digest text NOT NULL CHECK (receipt_digest ~ '^sha256:[0-9a-f]{64}$'),
  receipt jsonb NOT NULL CHECK (jsonb_typeof(receipt)='object' AND octet_length(receipt::text)<=16384
    AND receipt @> '{"operation":"candidate.admit","authority":"NONE","runtimeAuthorized":false,
      "dispatchAllowed":false,"productionAdmission":"DENY","releaseApproved":false}'::jsonb),
  PRIMARY KEY (tenant,nonce_id),
  UNIQUE (tenant,candidate_id,candidate_version),
  UNIQUE (tenant,manifest_digest),
  FOREIGN KEY (tenant,nonce_id) REFERENCES sovereign_nonce(tenant,nonce_id),
  FOREIGN KEY (tenant,receipt_digest) REFERENCES sovereign_nonce(tenant,execution_digest)
);
CREATE FUNCTION candidate_consumption_required() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM sovereign_nonce n JOIN candidate_admission_policy p USING (tenant)
   WHERE n.tenant=NEW.tenant AND n.nonce_id=NEW.nonce_id AND n.state='CONSUMED'
   AND n.execution_digest=NEW.receipt_digest
   AND NEW.receipt @> jsonb_build_object('tenant',n.tenant,'nonceId',n.nonce_id,
     'requestId',n.request_id,'nonceDigest',n.binding,'admittedAt',n.consumed_ms,
     'candidateId',NEW.candidate_id,'candidateVersion',NEW.candidate_version,
     'manifestDigest',NEW.manifest_digest,'policyRevision',p.revision,'policyDigest',p.policy_digest,
     'registryRevision',p.registry_revision,'registryDigest',p.registry_digest,'trustRevision',p.trust_revision))
 THEN RAISE EXCEPTION 'CANDIDATE_CONSUMPTION_REQUIRED' USING ERRCODE='42501'; END IF;
 RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION candidate_consumption_required() FROM PUBLIC;
CREATE TRIGGER admission_binding BEFORE INSERT ON candidate_admission
 FOR EACH ROW EXECUTE FUNCTION candidate_consumption_required();
CREATE TRIGGER admission_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON candidate_admission
 FOR EACH STATEMENT EXECUTE FUNCTION crf_verified_evidence_immutable();

REVOKE ALL ON candidate_admission_policy,candidate_admission FROM PUBLIC;
ALTER TABLE candidate_admission_policy ENABLE ROW LEVEL SECURITY;
-- The private schema owner controls policy rotation. Writers only read and lock.
CREATE POLICY admission_scope_read ON candidate_admission_policy FOR SELECT
 USING (crf_evidence_role_can(tenant,'proof_writer'));
-- PostgreSQL also applies UPDATE visibility to SELECT FOR SHARE. Permit
-- locking the scoped row only. Both WITH CHECK and the trigger forbid edits.
CREATE POLICY admission_scope_lock ON candidate_admission_policy FOR UPDATE
 USING (crf_evidence_role_can(tenant,'proof_writer')) WITH CHECK (false);
ALTER TABLE candidate_admission ENABLE ROW LEVEL SECURITY;
ALTER TABLE candidate_admission FORCE ROW LEVEL SECURITY;
CREATE POLICY admission_writer ON candidate_admission FOR INSERT
 WITH CHECK (crf_evidence_role_can(tenant,'proof_writer'));
CREATE POLICY admission_read ON candidate_admission FOR SELECT
 USING (crf_evidence_role_can(tenant,'proof_writer') OR crf_evidence_role_can(tenant,'verifier'));
