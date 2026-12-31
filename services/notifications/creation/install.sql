-- One-time installation. Run with psql -v ON_ERROR_STOP=1 -v binding=<approved recipient digest>.
BEGIN;
SET LOCAL lock_timeout = '1500ms';
SET LOCAL statement_timeout = '10s';
CREATE ROLE petwins_creation_writer NOLOGIN;
CREATE ROLE petwins_creation_delivery LOGIN CONNECTION LIMIT 2;
CREATE SCHEMA creation_push AUTHORIZATION petwins_creation_writer;
REVOKE ALL ON SCHEMA creation_push FROM PUBLIC;
SET LOCAL ROLE petwins_creation_writer;
CREATE TABLE creation_push.binding(pin text PRIMARY KEY CHECK (pin ~ '^[0-9a-f]{64}$'));
INSERT INTO creation_push.binding VALUES (:'binding');
CREATE TABLE creation_push.queue (
 session_id text PRIMARY KEY,
 id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
 revision bigint NOT NULL DEFAULT 1,
 acknowledged bigint NOT NULL DEFAULT 0,
 ref text UNIQUE,
 delivered text,
 attempted timestamptz,
 retry_at timestamptz NOT NULL DEFAULT now(),
 held boolean NOT NULL DEFAULT false
);
CREATE INDEX creation_push_ready ON creation_push.queue(retry_at) WHERE revision > acknowledged AND NOT held;

-- No network I/O or private values in NOTIFY. An update never registers an old session.
CREATE FUNCTION creation_push.enqueue() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
 IF TG_TABLE_NAME = 'petwins_creation_sessions' AND TG_OP = 'INSERT' THEN
   INSERT INTO creation_push.queue(session_id) VALUES (NEW.session_id) ON CONFLICT DO NOTHING;
 ELSE
   UPDATE creation_push.queue SET revision=revision+1,retry_at=now() WHERE session_id=NEW.session_id;
 END IF;
 IF FOUND THEN PERFORM pg_notify('petwins_creation_changed',''); END IF;
 RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION creation_push.enqueue() FROM PUBLIC;
RESET ROLE;

CREATE VIEW creation_push.pending WITH (security_barrier=true) AS
 SELECT q.id,q.revision,q.ref,q.delivered,q.attempted,
   q.attempted < now()-interval '50 minutes' AS expired,
   ceil(extract(epoch FROM q.retry_at-now())*1000) AS delay,
   s.status,s.created_at,s.completed_at,s.pet_name,coalesce(nullif(s.approved_breed,''),s.breed) breed,
   a.app_version,a.platform,a.os
 FROM creation_push.queue q JOIN public.petwins_creation_sessions s USING(session_id)
 LEFT JOIN LATERAL (
   SELECT app_version,platform,properties_json#>>'{session,identity,osVersion}' os
   FROM public.petwins_app_analytics_events
   WHERE device_id=s.device_id AND device_id<>'' AND event_type='app.process_heartbeat'
   AND received_at BETWEEN s.created_at-interval '60 minutes' AND s.created_at+interval '5 minutes'
   ORDER BY received_at DESC LIMIT 1
 ) a ON true
 WHERE q.revision>q.acknowledged AND NOT q.held
 AND NOT EXISTS (SELECT 1 FROM public.petwins_analytics_user_flags f WHERE f.user_id=s.user_id AND f.is_test)
 AND s.session_id NOT LIKE 'pet-sync:%' AND s.phase IS DISTINCT FROM 'account_pet_local_sync_completed'
 AND NOT EXISTS (SELECT 1 FROM public.petwins_creation_events e WHERE e.session_id=s.session_id AND e.metadata_json->>'skippedForAccountSync'='true')
 AND (s.session_id LIKE 'onboarding:%' OR EXISTS (SELECT 1 FROM public.petwins_creation_workflow_runs w WHERE w.session_id=s.session_id)
 OR EXISTS (SELECT 1 FROM public.petwins_web_creation_origins o WHERE o.session_id=s.session_id));
REVOKE ALL ON ALL TABLES IN SCHEMA creation_push FROM PUBLIC;
GRANT USAGE ON SCHEMA creation_push TO petwins_creation_delivery;
GRANT SELECT ON creation_push.pending,creation_push.binding TO petwins_creation_delivery;
GRANT SELECT(id,attempted),UPDATE(acknowledged,ref,delivered,attempted,retry_at,held) ON creation_push.queue TO petwins_creation_delivery;

CREATE TRIGGER creation_push_start AFTER INSERT ON public.petwins_creation_sessions
 FOR EACH ROW WHEN (NEW.session_id NOT LIKE 'pet-sync:%') EXECUTE FUNCTION creation_push.enqueue();
CREATE TRIGGER creation_push_change AFTER UPDATE OF status ON public.petwins_creation_sessions
 FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION creation_push.enqueue();
CREATE TRIGGER creation_push_workflow AFTER INSERT ON public.petwins_creation_workflow_runs
 FOR EACH ROW EXECUTE FUNCTION creation_push.enqueue();
CREATE TRIGGER creation_push_web AFTER INSERT ON public.petwins_web_creation_origins
 FOR EACH ROW EXECUTE FUNCTION creation_push.enqueue();
COMMIT;
