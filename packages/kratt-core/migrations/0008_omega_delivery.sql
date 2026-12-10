-- Local PostgreSQL settlement delivery. Apply after 0007 in the same
-- operator-owned schema. Existing settlements are not silently backfilled.
CREATE TABLE omega_delivery_outbox (
  journal_id text NOT NULL,
  event_id text NOT NULL,
  sequence integer NOT NULL,
  receipt_digest text NOT NULL CHECK (receipt_digest ~ '^sha256:[0-9a-f]{64}$'),
  evidence_digest text NOT NULL CHECK (evidence_digest ~ '^sha256:[0-9a-f]{64}$'),
  result_digest text NOT NULL CHECK (result_digest ~ '^sha256:[0-9a-f]{64}$'),
  journal_hash text NOT NULL CHECK (journal_hash ~ '^[0-9a-f]{64}$'),
  state text NOT NULL DEFAULT 'PENDING' CHECK (state IN ('PENDING','CLAIMED','ACKED','DEAD')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  available_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  claim_token uuid,
  claim_until timestamptz,
  PRIMARY KEY (journal_id,event_id),
  UNIQUE (journal_id,sequence),
  UNIQUE (journal_id,claim_token),
  FOREIGN KEY (journal_id,sequence) REFERENCES omega_journal_entries(journal_id,sequence),
  CHECK ((state IN ('CLAIMED','ACKED')) = (claim_token IS NOT NULL)),
  CHECK ((state='CLAIMED') = (claim_until IS NOT NULL))
);
CREATE TABLE omega_delivery_inbox (
  journal_id text NOT NULL,
  event_id text NOT NULL,
  receipt_digest text NOT NULL,
  evidence_digest text NOT NULL,
  result_digest text NOT NULL,
  journal_hash text NOT NULL,
  consumed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (journal_id,event_id),
  FOREIGN KEY (journal_id,event_id) REFERENCES omega_delivery_outbox(journal_id,event_id)
);
ALTER TABLE omega_delivery_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE omega_delivery_inbox ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON omega_delivery_outbox,omega_delivery_inbox FROM PUBLIC;

CREATE FUNCTION omega_delivery_enqueue() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
  IF NEW.value #>> '{receipt,settlement,accountId}' IS DISTINCT FROM NEW.journal_id OR
     NEW.value #>> '{receipt,settlement,status}' IS DISTINCT FROM 'COMMITTED' OR
     NEW.value #>> '{evidence,receiptDigest}' IS DISTINCT FROM NEW.value #>> '{receipt,receiptDigest}' THEN
    RAISE EXCEPTION 'OMEGA_DELIVERY_SETTLEMENT_BINDING' USING ERRCODE='23514';
  END IF;
  INSERT INTO omega_delivery_outbox(journal_id,event_id,sequence,receipt_digest,evidence_digest,result_digest,journal_hash)
  VALUES(NEW.journal_id,NEW.entry_id,NEW.sequence,NEW.value #>> '{receipt,receiptDigest}',
    NEW.value #>> '{evidence,contentDigest}',NEW.value #>> '{receipt,resultDigest}',NEW.hash);
  RETURN NEW;
END;
$$;

CREATE FUNCTION omega_delivery_claim(target text, token uuid, lease_ms integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE e omega_delivery_outbox%ROWTYPE;
BEGIN
  IF omega_role_can(target,'delivery') IS NOT TRUE THEN
    RAISE EXCEPTION 'OMEGA_DELIVERY_ROLE_REQUIRED' USING ERRCODE='42501';
  END IF;
  IF token IS NULL OR lease_ms IS NULL OR lease_ms NOT BETWEEN 100 AND 60000 THEN
    RAISE EXCEPTION 'OMEGA_DELIVERY_ARGUMENT' USING ERRCODE='22023';
  END IF;
  -- Oldest eligible event, independent concurrent consumers may claim other
  -- events. Delivery completion order is intentionally not guaranteed.
  LOOP
    SELECT * INTO e FROM omega_delivery_outbox o WHERE o.journal_id=target
      AND ((o.state='PENDING' AND o.available_at<=clock_timestamp())
           OR (o.state='CLAIMED' AND o.claim_until<=clock_timestamp()))
      ORDER BY o.sequence LIMIT 1 FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN RETURN NULL; END IF;
    IF e.attempts=5 THEN
      -- Exhausted attempt: only durable, matching inbox evidence can prove
      -- successful local delivery. A timeout alone never acknowledges it.
      IF EXISTS(SELECT 1 FROM omega_delivery_inbox i WHERE i.journal_id=target AND i.event_id=e.event_id
        AND (i.receipt_digest,i.evidence_digest,i.result_digest,i.journal_hash)=
            (e.receipt_digest,e.evidence_digest,e.result_digest,e.journal_hash)) THEN
        UPDATE omega_delivery_outbox SET state='ACKED',claim_until=NULL WHERE journal_id=target AND event_id=e.event_id;
      ELSE
        UPDATE omega_delivery_outbox SET state='DEAD',claim_token=NULL,claim_until=NULL
        WHERE journal_id=target AND event_id=e.event_id;
      END IF;
    ELSE
      UPDATE omega_delivery_outbox SET state='CLAIMED',attempts=e.attempts+1,
        claim_token=token,claim_until=clock_timestamp()+lease_ms*interval '1 millisecond'
      WHERE journal_id=target AND event_id=e.event_id RETURNING * INTO e;
      RETURN jsonb_build_object('eventId',e.event_id,'sequence',e.sequence,'attempt',e.attempts);
    END IF;
  END LOOP;
END;
$$;

CREATE FUNCTION omega_delivery_consume(target text, token uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE e omega_delivery_outbox%ROWTYPE; inserted integer;
BEGIN
  IF omega_role_can(target,'delivery') IS NOT TRUE THEN
    RAISE EXCEPTION 'OMEGA_DELIVERY_ROLE_REQUIRED' USING ERRCODE='42501';
  END IF;
  SELECT * INTO e FROM omega_delivery_outbox o WHERE o.journal_id=target AND o.claim_token=token
    AND o.state='CLAIMED' FOR UPDATE;
  IF NOT FOUND OR e.claim_until<=clock_timestamp() THEN RETURN 'STALE_CLAIM'; END IF;
  INSERT INTO omega_delivery_inbox(journal_id,event_id,receipt_digest,evidence_digest,result_digest,journal_hash)
    VALUES(e.journal_id,e.event_id,e.receipt_digest,e.evidence_digest,e.result_digest,e.journal_hash)
    ON CONFLICT (journal_id,event_id) DO NOTHING;
  GET DIAGNOSTICS inserted = ROW_COUNT;
  IF inserted=1 THEN RETURN 'CONSUMED'; END IF;
  PERFORM 1 FROM omega_delivery_inbox i WHERE i.journal_id=target AND i.event_id=e.event_id
    AND (i.receipt_digest,i.evidence_digest,i.result_digest,i.journal_hash)=
        (e.receipt_digest,e.evidence_digest,e.result_digest,e.journal_hash);
  IF NOT FOUND THEN RAISE EXCEPTION 'OMEGA_DELIVERY_INBOX_CONFLICT' USING ERRCODE='23514'; END IF;
  RETURN 'DUPLICATE';
END;
$$;

CREATE FUNCTION omega_delivery_ack(target text, token uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE e omega_delivery_outbox%ROWTYPE;
BEGIN
  IF omega_role_can(target,'delivery') IS NOT TRUE THEN
    RAISE EXCEPTION 'OMEGA_DELIVERY_ROLE_REQUIRED' USING ERRCODE='42501';
  END IF;
  SELECT * INTO e FROM omega_delivery_outbox o WHERE o.journal_id=target AND o.claim_token=token FOR UPDATE;
  IF NOT FOUND THEN RETURN 'STALE_CLAIM'; END IF;
  IF e.state='ACKED' THEN RETURN 'ACKED'; END IF;
  IF e.state<>'CLAIMED' OR e.claim_until<=clock_timestamp() THEN RETURN 'STALE_CLAIM'; END IF;
  PERFORM 1 FROM omega_delivery_inbox i WHERE i.journal_id=target AND i.event_id=e.event_id
    AND (i.receipt_digest,i.evidence_digest,i.result_digest,i.journal_hash)=
        (e.receipt_digest,e.evidence_digest,e.result_digest,e.journal_hash);
  IF NOT FOUND THEN RETURN 'INBOX_NOT_CONFIRMED'; END IF;
  UPDATE omega_delivery_outbox SET state='ACKED',claim_until=NULL WHERE journal_id=target AND event_id=e.event_id;
  RETURN 'ACKED';
END;
$$;

CREATE FUNCTION omega_delivery_retry(target text, token uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE e omega_delivery_outbox%ROWTYPE; next_state text;
BEGIN
  IF omega_role_can(target,'delivery') IS NOT TRUE THEN
    RAISE EXCEPTION 'OMEGA_DELIVERY_ROLE_REQUIRED' USING ERRCODE='42501';
  END IF;
  SELECT * INTO e FROM omega_delivery_outbox o WHERE o.journal_id=target AND o.claim_token=token
    AND o.state='CLAIMED' FOR UPDATE;
  IF NOT FOUND OR e.claim_until<=clock_timestamp() THEN RETURN 'STALE_CLAIM'; END IF;
  IF EXISTS(SELECT 1 FROM omega_delivery_inbox i WHERE i.journal_id=target AND i.event_id=e.event_id
    AND (i.receipt_digest,i.evidence_digest,i.result_digest,i.journal_hash)=
        (e.receipt_digest,e.evidence_digest,e.result_digest,e.journal_hash)) THEN
    UPDATE omega_delivery_outbox SET state='ACKED',claim_until=NULL WHERE journal_id=target AND event_id=e.event_id;
    RETURN 'ACKED';
  END IF;
  next_state=CASE WHEN e.attempts=5 THEN 'DEAD' ELSE 'PENDING' END;
  UPDATE omega_delivery_outbox SET state=next_state,claim_token=NULL,claim_until=NULL,
    available_at=clock_timestamp()+(1 << (e.attempts-1))*interval '100 milliseconds'
  WHERE journal_id=target AND event_id=e.event_id;
  RETURN next_state;
END;
$$;

CREATE FUNCTION omega_delivery_inspect(target text, page_limit integer, after_sequence integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE page jsonb;
BEGIN
  IF omega_role_can(target,'delivery') IS NOT TRUE THEN
    RAISE EXCEPTION 'OMEGA_DELIVERY_ROLE_REQUIRED' USING ERRCODE='42501';
  END IF;
  IF page_limit IS NULL OR page_limit NOT BETWEEN 1 AND 100 OR after_sequence IS NULL OR after_sequence<0 THEN
    RAISE EXCEPTION 'OMEGA_DELIVERY_ARGUMENT' USING ERRCODE='22023';
  END IF;
  SELECT coalesce(jsonb_agg(to_jsonb(v) ORDER BY v.sequence),'[]'::jsonb) INTO page FROM
    (SELECT o.sequence,o.event_id AS "eventId",o.state,o.attempts,o.receipt_digest AS "receiptDigest",
        o.evidence_digest AS "evidenceDigest",o.result_digest AS "resultDigest",
        EXISTS(SELECT 1 FROM omega_delivery_inbox i WHERE i.journal_id=target AND i.event_id=o.event_id)
          AS "locallyConsumed"
     FROM omega_delivery_outbox o WHERE o.journal_id=target AND o.sequence>after_sequence
     ORDER BY o.sequence LIMIT page_limit) v;
  RETURN page;
END;
$$;

DO $migration$
DECLARE routine text;
  schema_name text := current_schema();
BEGIN
  FOREACH routine IN ARRAY ARRAY['omega_delivery_enqueue()','omega_delivery_claim(text,uuid,integer)',
    'omega_delivery_consume(text,uuid)','omega_delivery_ack(text,uuid)','omega_delivery_retry(text,uuid)',
    'omega_delivery_inspect(text,integer,integer)']
  LOOP
    EXECUTE format('ALTER FUNCTION %I.%s SET search_path TO pg_catalog, %I, pg_temp',
      schema_name,routine,schema_name);
    EXECUTE format('REVOKE ALL ON FUNCTION %I.%s FROM PUBLIC',schema_name,routine);
  END LOOP;
END;
$migration$;

CREATE TRIGGER omega_enqueue_settlement
AFTER INSERT ON omega_journal_entries FOR EACH ROW
WHEN (NEW.kind='omega2-settled-v1') EXECUTE FUNCTION omega_delivery_enqueue();
