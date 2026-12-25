-- V20.8 NEXUS source-genome least-privilege database roles.
-- No login principals or passwords are created here. Operators grant membership
-- to their service login after independently reviewing the deployment topology.
BEGIN;

DO $nexus_roles$
DECLARE
  v_schema text := current_schema();
  v_role record;
BEGIN
  IF v_schema IS NULL THEN
    RAISE EXCEPTION 'NEXUS_SOURCE_LEDGER_SCHEMA_NOT_SELECTED';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='nexus_source_ledger_writer') THEN
    EXECUTE 'CREATE ROLE nexus_source_ledger_writer NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='nexus_source_ledger_reader') THEN
    EXECUTE 'CREATE ROLE nexus_source_ledger_reader NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT';
  END IF;

  FOR v_role IN
    SELECT rolname,rolcanlogin,rolsuper,rolcreatedb,rolcreaterole,rolinherit
    FROM pg_roles
    WHERE rolname IN ('nexus_source_ledger_writer','nexus_source_ledger_reader')
  LOOP
    IF v_role.rolcanlogin OR v_role.rolsuper OR v_role.rolcreatedb OR
       v_role.rolcreaterole OR v_role.rolinherit THEN
      RAISE EXCEPTION 'NEXUS_SOURCE_LEDGER_ROLE_ATTRIBUTES_UNSAFE: %',v_role.rolname;
    END IF;
  END LOOP;

  EXECUTE format('GRANT USAGE ON SCHEMA %I TO nexus_source_ledger_writer,nexus_source_ledger_reader',v_schema);

  EXECUTE format(
    'REVOKE ALL ON %I.source_genome_snapshots,%I.source_genome_snapshot_files,%I.source_genome_integrity_events FROM PUBLIC,nexus_source_ledger_writer,nexus_source_ledger_reader',
    v_schema,v_schema,v_schema
  );

  EXECUTE format(
    'GRANT SELECT,INSERT ON %I.source_genome_snapshots,%I.source_genome_snapshot_files,%I.source_genome_integrity_events TO nexus_source_ledger_writer',
    v_schema,v_schema,v_schema
  );
  EXECUTE format(
    'GRANT SELECT ON %I.source_genome_snapshots,%I.source_genome_snapshot_files,%I.source_genome_integrity_events TO nexus_source_ledger_reader',
    v_schema,v_schema,v_schema
  );
END;
$nexus_roles$;

COMMIT;
