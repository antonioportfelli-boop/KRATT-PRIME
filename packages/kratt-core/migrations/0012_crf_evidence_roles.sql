-- FTC-18 CRF role separation. Provision LOGIN roles out of band; this
-- migration only binds existing non-privileged LOGIN identities to one tenant.
CREATE TABLE crf_evidence_access (
  login_oid oid NOT NULL,
  tenant text NOT NULL CHECK (tenant ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'),
  access_kind text NOT NULL CHECK (access_kind IN ('proof_writer','verifier','observatory')),
  PRIMARY KEY (login_oid,tenant),
  UNIQUE (login_oid)
);
REVOKE ALL ON crf_evidence_access FROM PUBLIC;

CREATE FUNCTION crf_evidence_role_can(target text, permission text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER AS $$
  SELECT EXISTS (
    SELECT 1 FROM crf_evidence_access
    WHERE login_oid = session_user::regrole::oid
      AND tenant = target AND access_kind = permission
  )
$$;
REVOKE ALL ON FUNCTION crf_evidence_role_can(text,text) FROM PUBLIC;

CREATE FUNCTION crf_bind_evidence_login(login regrole, target text, permission text)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  candidate pg_catalog.pg_roles%ROWTYPE;
  ns text := (
    SELECT n.nspname FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
    WHERE p.oid=pg_catalog.to_regprocedure('crf_bind_evidence_login(regrole,text,text)')
  );
BEGIN
  SELECT * INTO STRICT candidate FROM pg_catalog.pg_roles WHERE oid = login::oid;
  IF ns IS NULL OR ns IN ('public','pg_catalog','information_schema') OR
     target IS NULL OR target !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' OR
     permission NOT IN ('proof_writer','verifier','observatory') OR
     NOT candidate.rolcanlogin OR candidate.rolsuper OR candidate.rolcreaterole
     OR candidate.rolcreatedb OR candidate.rolbypassrls OR candidate.rolreplication
     OR EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members WHERE member = login::oid)
     OR candidate.rolname = current_user
     OR pg_catalog.has_schema_privilege(login::oid, ns, 'CREATE')
  THEN
    RAISE EXCEPTION 'CRF_ROLE_BINDING_REFUSED' USING ERRCODE = '42501';
  END IF;

  INSERT INTO crf_evidence_access(login_oid,tenant,access_kind)
    VALUES(login::oid,target,permission);

  EXECUTE format('GRANT USAGE ON SCHEMA %I TO %I', ns, candidate.rolname);
  EXECUTE format('GRANT EXECUTE ON FUNCTION %I.crf_evidence_role_can(text,text) TO %I',
    ns,candidate.rolname);

  CASE permission
    WHEN 'proof_writer' THEN
      EXECUTE format('GRANT SELECT, INSERT ON %I.crf_release_floor TO %I',ns,candidate.rolname);
      EXECUTE format('GRANT UPDATE(revision,manifest_digest) ON %I.crf_release_floor TO %I',ns,candidate.rolname);
      EXECUTE format('GRANT SELECT, INSERT ON %I.crf_challenge TO %I',ns,candidate.rolname);
      EXECUTE format('GRANT UPDATE(consumed_at,observation_digest,receipt_digest) ON %I.crf_challenge TO %I',ns,candidate.rolname);
      EXECUTE format('GRANT SELECT, INSERT ON %I.crf_verified_evidence TO %I',ns,candidate.rolname);
    WHEN 'verifier' THEN
      EXECUTE format('GRANT SELECT ON %I.crf_challenge, %I.crf_verified_evidence TO %I',
        ns,ns,candidate.rolname);
    WHEN 'observatory' THEN
      EXECUTE format('GRANT SELECT ON %I.crf_verified_evidence TO %I',ns,candidate.rolname);
    ELSE
      RAISE EXCEPTION 'CRF_ROLE_BINDING_REFUSED' USING ERRCODE = '42501';
  END CASE;
END
$$;
REVOKE ALL ON FUNCTION crf_bind_evidence_login(regrole,text,text) FROM PUBLIC;

ALTER TABLE crf_release_floor ENABLE ROW LEVEL SECURITY;
ALTER TABLE crf_release_floor FORCE ROW LEVEL SECURITY;
ALTER TABLE crf_challenge ENABLE ROW LEVEL SECURITY;
ALTER TABLE crf_challenge FORCE ROW LEVEL SECURITY;
ALTER TABLE crf_verified_evidence ENABLE ROW LEVEL SECURITY;
ALTER TABLE crf_verified_evidence FORCE ROW LEVEL SECURITY;

CREATE POLICY crf_floor_select ON crf_release_floor FOR SELECT USING (
  crf_evidence_role_can(tenant,'proof_writer')
);
CREATE POLICY crf_floor_insert ON crf_release_floor FOR INSERT WITH CHECK (
  crf_evidence_role_can(tenant,'proof_writer')
);
CREATE POLICY crf_floor_update ON crf_release_floor FOR UPDATE USING (
  crf_evidence_role_can(tenant,'proof_writer')
) WITH CHECK (
  crf_evidence_role_can(tenant,'proof_writer')
);

CREATE POLICY crf_challenge_select ON crf_challenge FOR SELECT USING (
  crf_evidence_role_can(tenant,'proof_writer') OR
  crf_evidence_role_can(tenant,'verifier')
);
CREATE POLICY crf_challenge_insert ON crf_challenge FOR INSERT WITH CHECK (
  crf_evidence_role_can(tenant,'proof_writer')
);
CREATE POLICY crf_challenge_update ON crf_challenge FOR UPDATE USING (
  crf_evidence_role_can(tenant,'proof_writer')
) WITH CHECK (
  crf_evidence_role_can(tenant,'proof_writer')
);

CREATE POLICY crf_evidence_select ON crf_verified_evidence FOR SELECT USING (
  crf_evidence_role_can(tenant,'proof_writer') OR
  crf_evidence_role_can(tenant,'verifier') OR
  crf_evidence_role_can(tenant,'observatory')
);
CREATE POLICY crf_evidence_insert ON crf_verified_evidence FOR INSERT WITH CHECK (
  crf_evidence_role_can(tenant,'proof_writer')
);

CREATE FUNCTION crf_verified_evidence_no_truncate() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'CRF_VERIFIED_EVIDENCE_TRUNCATE_DENIED' USING ERRCODE = '42501';
END
$$;
CREATE TRIGGER crf_verified_evidence_no_truncate
BEFORE TRUNCATE ON crf_verified_evidence
FOR EACH STATEMENT EXECUTE FUNCTION crf_verified_evidence_no_truncate();
REVOKE ALL ON FUNCTION crf_verified_evidence_no_truncate() FROM PUBLIC;

DO $$
DECLARE ns text := current_schema();
BEGIN
  EXECUTE format('ALTER FUNCTION %I.crf_evidence_role_can(text,text) SET search_path TO pg_catalog,%I,pg_temp',ns,ns);
  EXECUTE format('ALTER FUNCTION %I.crf_bind_evidence_login(regrole,text,text) SET search_path TO pg_catalog,%I,pg_temp',ns,ns);
  EXECUTE format('ALTER FUNCTION %I.crf_verified_evidence_no_truncate() SET search_path TO pg_catalog,%I,pg_temp',ns,ns);
END
$$;
