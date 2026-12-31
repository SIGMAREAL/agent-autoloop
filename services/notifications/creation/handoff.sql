-- Run once after pausing the old process and before starting the new consumer.
BEGIN;
SET LOCAL lock_timeout = '1500ms';
SET LOCAL statement_timeout = '10s';
CREATE TEMP TABLE takeover ON COMMIT DROP AS SELECT :'snapshot'::jsonb AS data;
CREATE TEMP TABLE receipts(key text PRIMARY KEY, ref text UNIQUE NOT NULL, status text NOT NULL) ON COMMIT DROP;
INSERT INTO receipts SELECT r.* FROM takeover,
 jsonb_to_recordset(data->'cards') AS r(key text, ref text, status text);
DO $$
BEGIN
 IF NOT pg_try_advisory_xact_lock(604724172)
 OR NOT EXISTS(SELECT FROM takeover,creation_push.binding WHERE data->>'pin'=pin
   AND (data->>'started')::bigint>0 AND jsonb_typeof(data->'cards')='array')
 OR EXISTS(SELECT FROM creation_push.queue WHERE attempted IS NOT NULL OR ref IS NOT NULL OR acknowledged>0)
 THEN RAISE EXCEPTION 'unsafe handoff'; END IF;
END $$;
-- The old Mac key was SHA-256(pin + NUL + session_id), truncated to 40 hex digits.
INSERT INTO creation_push.queue(session_id,ref,delivered)
SELECT s.session_id,r.ref,r.status
FROM public.petwins_creation_sessions s CROSS JOIN takeover
LEFT JOIN receipts r ON r.key=left(encode(sha256(convert_to(data->>'pin','UTF8')||decode('00','hex')||convert_to(s.session_id,'UTF8')),'hex'),40)
WHERE s.created_at>=to_timestamp((data->>'started')::bigint/1000.0) AND s.session_id NOT LIKE 'pet-sync:%'
ON CONFLICT(session_id) DO UPDATE SET ref=excluded.ref, delivered=excluded.delivered;
DO $$
BEGIN
 IF EXISTS(SELECT ref FROM receipts EXCEPT SELECT ref FROM creation_push.queue)
 THEN RAISE EXCEPTION 'unmatched receipt'; END IF;
END $$;
COMMIT;
