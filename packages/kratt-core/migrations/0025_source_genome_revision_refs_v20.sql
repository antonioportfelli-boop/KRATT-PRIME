-- V20.8 follow-up: preserve revision ancestry and complete observed refs.
BEGIN;
ALTER TABLE source_genome_snapshots
  ADD COLUMN parent_shas jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(parent_shas) = 'array'),
  ADD COLUMN refs jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(refs) = 'array');
COMMIT;
