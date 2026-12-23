-- V20.8 NEXUS source-genome append-only custody ledger.
-- Metadata and content digests only; never stores source file contents.
BEGIN;
CREATE TABLE source_genome_snapshots (
  snapshot_id text PRIMARY KEY CHECK (snapshot_id ~ '^[a-f0-9]{64}$'),
  schema_version text NOT NULL CHECK (schema_version = '3xtrinity.source-genome/v1'),
  repository_id text NOT NULL CHECK (repository_id ~ '^[1-9][0-9]*$'),
  provider text NOT NULL CHECK (provider IN ('github','gitlab')),
  commit_sha text NOT NULL CHECK (commit_sha ~ '^([a-f0-9]{40}|[a-f0-9]{64})$'),
  tree_sha text NOT NULL CHECK (tree_sha ~ '^([a-f0-9]{40}|[a-f0-9]{64})$'),
  manifest_sha256 text NOT NULL CHECK (manifest_sha256 ~ '^[a-f0-9]{64}$'),
  metrics jsonb NOT NULL CHECK (jsonb_typeof(metrics) = 'object'),
  observed_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (provider, repository_id, commit_sha, tree_sha, manifest_sha256)
);
CREATE TABLE source_genome_snapshot_files (
  snapshot_id text NOT NULL REFERENCES source_genome_snapshots(snapshot_id),
  path text NOT NULL CHECK (length(path) BETWEEN 1 AND 1024 AND path !~ '(^/|(^|/)\.\.?(/|$)|\\|:|\x00)'),
  git_blob_sha text NOT NULL CHECK (git_blob_sha ~ '^([a-f0-9]{40}|[a-f0-9]{64})$'),
  sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  size_bytes bigint NOT NULL CHECK (size_bytes >= 0),
  language text NOT NULL,
  classification text NOT NULL CHECK (classification IN ('SOURCE','TEST','DOC','CONFIG','GENERATED','DEPENDENCY','BINARY','UNKNOWN')),
  mode text NOT NULL CHECK (mode IN ('100644','100755')),
  line_count bigint CHECK (line_count IS NULL OR line_count >= 0),
  PRIMARY KEY (snapshot_id, path)
);
CREATE INDEX source_genome_files_sha256_idx ON source_genome_snapshot_files(sha256);
CREATE INDEX source_genome_repo_observed_idx ON source_genome_snapshots(repository_id, observed_at DESC);
CREATE TABLE source_genome_integrity_events (
  event_id text PRIMARY KEY CHECK (event_id ~ '^[a-f0-9]{64}$'),
  snapshot_id text NOT NULL REFERENCES source_genome_snapshots(snapshot_id),
  event_type text NOT NULL CHECK (event_type = 'SOURCE_SNAPSHOT_RECORDED'),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE OR REPLACE FUNCTION source_genome_reject_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'SOURCE_GENOME_LEDGER_APPEND_ONLY' USING ERRCODE = '42501';
END $$;
CREATE TRIGGER source_genome_snapshots_immutable
  BEFORE UPDATE OR DELETE OR TRUNCATE ON source_genome_snapshots
  FOR EACH STATEMENT EXECUTE FUNCTION source_genome_reject_mutation();
CREATE TRIGGER source_genome_files_immutable
  BEFORE UPDATE OR DELETE OR TRUNCATE ON source_genome_snapshot_files
  FOR EACH STATEMENT EXECUTE FUNCTION source_genome_reject_mutation();
CREATE TRIGGER source_genome_events_immutable
  BEFORE UPDATE OR DELETE OR TRUNCATE ON source_genome_integrity_events
  FOR EACH STATEMENT EXECUTE FUNCTION source_genome_reject_mutation();
REVOKE ALL ON source_genome_snapshots, source_genome_snapshot_files, source_genome_integrity_events FROM PUBLIC;
COMMIT;