-- Append-only sandbox deny fence. An acknowledged revocation denies subsequent admission.
CREATE TABLE drc_grant_revocation (
 account_id text NOT NULL,
 grant_digest text NOT NULL CHECK (grant_digest ~ '^sha256:[0-9a-f]{64}$'),
 statement jsonb NOT NULL CHECK (jsonb_typeof(statement)='object' AND octet_length(statement::text)<=8192),
 PRIMARY KEY(account_id,grant_digest)
);
