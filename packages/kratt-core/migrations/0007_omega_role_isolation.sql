-- Opt-in migration. Install as the owner in a dedicated schema, before routing
-- requests to independently authenticated, non-owner LOGIN roles.
CREATE TABLE omega_journal_access (
  login_oid oid PRIMARY KEY,
  journal_id text NOT NULL REFERENCES omega_journal_heads(journal_id),
  access_kind text NOT NULL CHECK (access_kind IN ('writer','lease','evidence','delivery'))
);
REVOKE ALL ON omega_journal_access, omega_journal_heads, omega_journal_entries FROM PUBLIC;

CREATE FUNCTION omega_role_can(target text, permission text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER AS $$
  SELECT EXISTS (SELECT 1 FROM omega_journal_access
    WHERE login_oid = session_user::regrole::oid
      AND journal_id = target AND access_kind = permission)
$$;
REVOKE ALL ON FUNCTION omega_role_can(text,text) FROM PUBLIC;

ALTER TABLE omega_journal_heads ENABLE ROW LEVEL SECURITY;
ALTER TABLE omega_journal_entries ENABLE ROW LEVEL SECURITY;
CREATE POLICY omega_head_read ON omega_journal_heads FOR SELECT USING (
  omega_role_can(journal_id,'writer') OR omega_role_can(journal_id,'lease')
  OR omega_role_can(journal_id,'evidence')
);
CREATE POLICY omega_head_change ON omega_journal_heads FOR UPDATE USING (
  lease_required AND (omega_role_can(journal_id,'writer') OR omega_role_can(journal_id,'lease'))
) WITH CHECK (
  lease_required AND (omega_role_can(journal_id,'writer') OR omega_role_can(journal_id,'lease'))
);
CREATE POLICY omega_entry_read ON omega_journal_entries FOR SELECT USING (
  omega_role_can(journal_id,'writer') OR omega_role_can(journal_id,'evidence')
);
CREATE POLICY omega_entry_append ON omega_journal_entries FOR INSERT WITH CHECK (
  omega_role_can(journal_id,'writer')
);

-- These guards also apply to trusted legacy journal writes after this opt-in.
-- The only valid mutation to a head's chain coordinates is one matching append.
CREATE FUNCTION omega_guard_head_advance() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.sequence <> OLD.sequence + 1 OR NOT EXISTS (
    SELECT 1 FROM omega_journal_entries
    WHERE journal_id = OLD.journal_id AND sequence = NEW.sequence
      AND previous_hash = OLD.hash AND hash = NEW.hash
  ) THEN
    RAISE EXCEPTION 'OMEGA_HEAD_REQUIRES_LINKED_APPEND' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER omega_head_link BEFORE UPDATE OF sequence, hash ON omega_journal_heads
FOR EACH ROW EXECUTE FUNCTION omega_guard_head_advance();

CREATE FUNCTION omega_guard_committed_append() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE h omega_journal_heads%ROWTYPE;
BEGIN
  SELECT * INTO STRICT h FROM omega_journal_heads WHERE journal_id = NEW.journal_id;
  IF h.sequence < NEW.sequence OR
     (h.sequence = NEW.sequence AND h.hash <> NEW.hash) OR
     (NEW.sequence = 1 AND NEW.previous_hash <> repeat('0',64)) OR
     (NEW.sequence > 1 AND NOT EXISTS (
       SELECT 1 FROM omega_journal_entries WHERE journal_id = NEW.journal_id
         AND sequence = NEW.sequence - 1 AND hash = NEW.previous_hash
     )) THEN
    RAISE EXCEPTION 'OMEGA_ENTRY_REQUIRES_COMMITTED_HEAD' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE CONSTRAINT TRIGGER omega_entry_link AFTER INSERT ON omega_journal_entries
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION omega_guard_committed_append();

-- Owner-only provisioning. Actual LOGIN creation and role memberships are
-- controlled out of band. Require a dedicated login that inherits no roles.
CREATE FUNCTION omega_bind_login(login regrole, target text, permission text)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  candidate pg_catalog.pg_roles%ROWTYPE;
  ns text := current_schema();
BEGIN
  SELECT * INTO STRICT candidate FROM pg_catalog.pg_roles WHERE oid = login::oid;
  IF NOT candidate.rolcanlogin OR candidate.rolsuper OR candidate.rolcreaterole
     OR candidate.rolcreatedb OR candidate.rolbypassrls OR candidate.rolreplication
     OR EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members WHERE member = login::oid)
     OR candidate.rolname = current_user
     OR pg_catalog.has_schema_privilege(login::oid, ns, 'CREATE')
     OR NOT EXISTS (SELECT 1 FROM omega_journal_heads WHERE journal_id=target AND lease_required)
  THEN
    RAISE EXCEPTION 'OMEGA_ROLE_BINDING_REFUSED' USING ERRCODE = '42501';
  END IF;
  INSERT INTO omega_journal_access VALUES (login::oid,target,permission);
  EXECUTE format('GRANT USAGE ON SCHEMA %I TO %I', ns, candidate.rolname);
  EXECUTE format('GRANT EXECUTE ON FUNCTION %I.omega_role_can(text,text) TO %I', ns, candidate.rolname);
  CASE permission
    WHEN 'writer' THEN
      EXECUTE format('GRANT SELECT, UPDATE(sequence,hash) ON %I.omega_journal_heads TO %I', ns,candidate.rolname);
      EXECUTE format('GRANT SELECT, INSERT ON %I.omega_journal_entries TO %I', ns,candidate.rolname);
    WHEN 'lease' THEN
      EXECUTE format('GRANT SELECT(journal_id,lease_required,lease_epoch,lease_owner,lease_until), UPDATE(lease_epoch,lease_owner,lease_until) ON %I.omega_journal_heads TO %I', ns,candidate.rolname);
    WHEN 'evidence' THEN
      EXECUTE format('GRANT SELECT(journal_id,sequence,hash) ON %I.omega_journal_heads TO %I', ns,candidate.rolname);
      EXECUTE format('GRANT SELECT(journal_id,sequence,entry_id,kind,previous_hash,hash) ON %I.omega_journal_entries TO %I', ns,candidate.rolname);
    WHEN 'delivery' THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %I.omega_delivery_claim(text,uuid,integer), %I.omega_delivery_consume(text,uuid), %I.omega_delivery_ack(text,uuid), %I.omega_delivery_retry(text,uuid), %I.omega_delivery_inspect(text,integer,integer) TO %I',
        ns,ns,ns,ns,ns,candidate.rolname);
    ELSE RAISE EXCEPTION 'OMEGA_ROLE_BINDING_REFUSED' USING ERRCODE = '42501';
  END CASE;
END
$$;
REVOKE ALL ON FUNCTION omega_bind_login(regrole,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION omega_guard_head_advance(), omega_guard_committed_append(), omega_guard_lease_write() FROM PUBLIC;

DO $$
DECLARE ns text := current_schema();
BEGIN
  IF ns IN ('public','pg_catalog','information_schema') THEN
    RAISE EXCEPTION 'OMEGA_DEDICATED_SCHEMA_REQUIRED';
  END IF;
  EXECUTE format('ALTER FUNCTION %I.omega_role_can(text,text) SET search_path TO pg_catalog,%I,pg_temp', ns,ns);
  -- current_schema() in the provisioning function intentionally identifies the
  -- dedicated schema rather than pg_catalog. Built-ins still resolve first.
  EXECUTE format('ALTER FUNCTION %I.omega_bind_login(regrole,text,text) SET search_path TO %I,pg_temp', ns,ns);
  EXECUTE format('ALTER FUNCTION %I.omega_guard_head_advance() SET search_path TO pg_catalog,%I,pg_temp', ns,ns);
  EXECUTE format('ALTER FUNCTION %I.omega_guard_committed_append() SET search_path TO pg_catalog,%I,pg_temp', ns,ns);
  EXECUTE format('ALTER FUNCTION %I.omega_guard_lease_write() SET search_path TO pg_catalog,%I,pg_temp', ns,ns);
END
$$;
