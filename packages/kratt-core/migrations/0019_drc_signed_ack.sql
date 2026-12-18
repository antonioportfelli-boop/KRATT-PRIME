-- Additive sandbox migration. Do not fabricate historical ACKs for pre-existing DELIVERED rows.
CREATE TABLE drc_delivery_ack (
 account_id text NOT NULL,
 task_id text NOT NULL,
 event_id text NOT NULL,
 event_digest text NOT NULL CHECK (event_digest ~ '^sha256:[0-9a-f]{64}$'),
 receipt_digest text NOT NULL CHECK (receipt_digest ~ '^sha256:[0-9a-f]{64}$'),
 proof jsonb NOT NULL CHECK (jsonb_typeof(proof)='object' AND octet_length(proof::text)<=8192),
 accepted_at bigint NOT NULL CHECK (accepted_at>0),
 PRIMARY KEY(account_id,task_id),
 UNIQUE(account_id,event_id),
 FOREIGN KEY(account_id,task_id) REFERENCES drc_outbox(account_id,task_id)
);
