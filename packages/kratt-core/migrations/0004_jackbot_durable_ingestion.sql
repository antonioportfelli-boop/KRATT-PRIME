-- JACKBOT durable provider ingestion cursors and source freshness.
-- Apply only through the reviewed migration process. This migration is non-destructive.
BEGIN;

CREATE TABLE IF NOT EXISTS kratt_jackbot_ingestion_cursors (
  cursor_hash CHAR(64) PRIMARY KEY CHECK (cursor_hash ~ '^[a-f0-9]{64}$'),
  -- Raw opaque reference is restricted to the server-side runtime role only.
  -- Provider credentials are never stored in this table.
  cursor_ref CHAR(43) NOT NULL UNIQUE CHECK (cursor_ref ~ '^[A-Za-z0-9_-]{43}$'),
  principal_ref TEXT NOT NULL,
  provider TEXT NOT NULL,
  account_ref TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  target_ref TEXT NOT NULL,
  original_task_id TEXT NOT NULL,
  request_digest CHAR(71) NOT NULL CHECK (request_digest ~ '^sha256:[a-f0-9]{64}$'),
  binding_digest CHAR(71) NOT NULL CHECK (binding_digest ~ '^sha256:[a-f0-9]{64}$'),
  source_ref TEXT NOT NULL,
  current_page INTEGER NOT NULL DEFAULT 1 CHECK (current_page BETWEEN 1 AND 100000),
  previous_evidence_ref TEXT,
  previous_result_ref TEXT,
  state TEXT NOT NULL CHECK (state IN (
    'CURSOR_CREATED','CURSOR_ACTIVE','CURSOR_ADVANCED','CURSOR_COMPLETED',
    'CURSOR_EXPIRED','CURSOR_INVALID','CURSOR_BLOCKED','CURSOR_RETRYABLE'
  )),
  freshness_threshold_ms INTEGER NOT NULL DEFAULT 300000
    CHECK (freshness_threshold_ms BETWEEN 1000 AND 2592000000),
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  lease_owner TEXT,
  lease_token TEXT,
  lease_until TIMESTAMPTZ,
  fencing_token BIGINT NOT NULL DEFAULT 0 CHECK (fencing_token >= 0),
  UNIQUE (principal_ref, provider, account_ref, operation_id, resource_type, target_ref, original_task_id, binding_digest),
  CHECK (
    (lease_owner IS NULL AND lease_token IS NULL AND lease_until IS NULL)
    OR
    (lease_owner IS NOT NULL AND lease_token IS NOT NULL AND lease_until IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS kratt_jackbot_cursor_resume_idx
  ON kratt_jackbot_ingestion_cursors(state, expires_at, lease_until);

CREATE INDEX IF NOT EXISTS kratt_jackbot_cursor_source_idx
  ON kratt_jackbot_ingestion_cursors(source_ref, updated_at DESC);

CREATE TABLE IF NOT EXISTS kratt_jackbot_ingestion_pages (
  cursor_hash CHAR(64) NOT NULL
    REFERENCES kratt_jackbot_ingestion_cursors(cursor_hash) ON DELETE RESTRICT,
  page_number INTEGER NOT NULL CHECK (page_number BETWEEN 1 AND 100000),
  page_request_digest CHAR(71) NOT NULL CHECK (page_request_digest ~ '^sha256:[a-f0-9]{64}$'),
  response_digest CHAR(71) NOT NULL CHECK (response_digest ~ '^sha256:[a-f0-9]{64}$'),
  result_ref TEXT NOT NULL,
  evidence_ref TEXT NOT NULL,
  observed_at TIMESTAMPTZ NOT NULL,
  next_page INTEGER CHECK (next_page IS NULL OR next_page BETWEEN 2 AND 100000),
  PRIMARY KEY (cursor_hash, page_number),
  CHECK (next_page IS NULL OR next_page > page_number)
);

CREATE INDEX IF NOT EXISTS kratt_jackbot_ingestion_pages_observed_idx
  ON kratt_jackbot_ingestion_pages(observed_at DESC);

CREATE TABLE IF NOT EXISTS kratt_jackbot_source_freshness (
  source_ref TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  account_ref TEXT NOT NULL,
  target_ref TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  last_successful_request_at TIMESTAMPTZ,
  last_successful_page_at TIMESTAMPTZ,
  last_complete_ingestion_at TIMESTAMPTZ,
  last_failed_at TIMESTAMPTZ,
  last_evidence_ref TEXT,
  cursor_hash CHAR(64),
  active_cursor_ref CHAR(43) CHECK (active_cursor_ref IS NULL OR active_cursor_ref ~ '^[A-Za-z0-9_-]{43}$'),
  freshness_threshold_ms INTEGER NOT NULL DEFAULT 300000
    CHECK (freshness_threshold_ms BETWEEN 1000 AND 2592000000),
  next_poll_at TIMESTAMPTZ,
  last_error_code TEXT CHECK (last_error_code IS NULL OR last_error_code ~ '^[A-Z0-9_:-]{1,96}$'),
  evidence_expires_at TIMESTAMPTZ,
  pagination_complete BOOLEAN NOT NULL DEFAULT FALSE,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at TIMESTAMPTZ NOT NULL,
  CHECK (last_successful_page_at IS NOT NULL OR pagination_complete = FALSE)
);

CREATE INDEX IF NOT EXISTS kratt_jackbot_source_freshness_state_idx
  ON kratt_jackbot_source_freshness(enabled, pagination_complete, last_successful_page_at);

CREATE INDEX IF NOT EXISTS kratt_jackbot_source_resume_idx
  ON kratt_jackbot_source_freshness(source_ref, active_cursor_ref)
  WHERE active_cursor_ref IS NOT NULL;

CREATE OR REPLACE FUNCTION kratt_reject_jackbot_ingestion_page_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'JACKBOT_INGESTION_PAGE_APPEND_ONLY';
END;
$$;

DROP TRIGGER IF EXISTS kratt_jackbot_ingestion_page_no_update ON kratt_jackbot_ingestion_pages;
CREATE TRIGGER kratt_jackbot_ingestion_page_no_update
  BEFORE UPDATE ON kratt_jackbot_ingestion_pages
  FOR EACH ROW EXECUTE FUNCTION kratt_reject_jackbot_ingestion_page_mutation();

DROP TRIGGER IF EXISTS kratt_jackbot_ingestion_page_no_delete ON kratt_jackbot_ingestion_pages;
CREATE TRIGGER kratt_jackbot_ingestion_page_no_delete
  BEFORE DELETE ON kratt_jackbot_ingestion_pages
  FOR EACH ROW EXECUTE FUNCTION kratt_reject_jackbot_ingestion_page_mutation();

COMMIT;
