-- Append private profile fields to the pending view without granting account table access.
BEGIN;
SET LOCAL lock_timeout='1500ms';
SET LOCAL statement_timeout='12s';
\ir ../../../packages/pet-history.sql
REVOKE ALL ON creation_push.pet_history FROM PUBLIC, petwins_creation_delivery;
-- A rapid status change can be committed before the listener reads the failed revision.
ALTER TABLE creation_push.queue ADD COLUMN IF NOT EXISTS prior_failure text;
CREATE OR REPLACE VIEW creation_push.account_details AS
SELECT d.*,u.avatar_url,a.login_provider,
 CASE WHEN a.login_provider='phone' THEN
   coalesce(CASE WHEN u.primary_provider='phone' THEN nullif(u.phone,'') END,i.phone)
 WHEN a.login_provider IN ('apple','web_apple','email') THEN
   coalesce(CASE WHEN u.primary_provider=a.identity_provider THEN nullif(u.email,'') END,i.email)
 END AS login_identifier,
 h.ordinal,h.created_total,h.prior_created,h.created_day,h.owned_total,
 CASE WHEN receipt.prior_failure IS NOT NULL THEN
  coalesce(h.journey,'{}'::jsonb)||jsonb_build_object('prior_failure',receipt.prior_failure)
 ELSE h.journey END AS journey
FROM creation_push.details d
LEFT JOIN creation_push.queue receipt ON receipt.session_id=d.session_id
LEFT JOIN creation_push.pet_history h ON h.session_id=d.session_id
LEFT JOIN public.petwins_users u ON u.id=d.user_id AND u.deleted_at IS NULL AND u.account_state='active'
CROSS JOIN LATERAL (
 SELECT coalesce(nullif(d.provider,''),u.primary_provider) AS login_provider,
        CASE WHEN d.provider='web_apple' THEN 'apple' ELSE coalesce(nullif(d.provider,''),u.primary_provider) END AS identity_provider
) a
LEFT JOIN LATERAL (
 SELECT min(nullif(phone,'')) phone,min(nullif(email,'')) email
 FROM public.petwins_user_identities
 WHERE user_id=u.id AND released_at IS NULL AND provider=a.identity_provider
 HAVING count(distinct nullif(phone,''))<=1 AND count(distinct nullif(email,''))<=1
) i ON true;
REVOKE ALL ON creation_push.account_details FROM PUBLIC, petwins_creation_delivery;
CREATE OR REPLACE VIEW creation_push.cards WITH (security_barrier=true) AS
 SELECT p.id,p.revision,p.ref,p.delivered,p.attempted,p.expired,p.delay,q.rendered,d.*
 FROM creation_push.pending p JOIN creation_push.queue q ON p.id=q.id
 JOIN creation_push.account_details d ON d.session_id=q.session_id;
-- The local link and formal record can arrive after the completion receipt, in either order.
GRANT SELECT(local_pet_id) ON public.petwins_creation_sessions TO petwins_creation_writer;
SET LOCAL ROLE petwins_creation_writer;
CREATE OR REPLACE FUNCTION creation_push.formal_link() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
 UPDATE creation_push.queue q SET revision=revision+1
 FROM public.petwins_creation_sessions s
 WHERE q.session_id=s.session_id AND NOT q.held AND s.created_at>now()-interval '14 days'
 AND s.user_id=NEW.creator_user_id AND s.device_id=NEW.first_device_id
 AND s.local_pet_id=NEW.first_device_local_pet_id AND s.created_at<=NEW.created_at;
 IF FOUND THEN PERFORM pg_notify('petwins_creation_changed',''); END IF;
 RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION creation_push.formal_link() FROM PUBLIC;
-- The existing status trigger already increments the revision and notifies at commit.
CREATE OR REPLACE FUNCTION creation_push.remember_failure() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 UPDATE creation_push.queue SET prior_failure=OLD.status
 WHERE session_id=NEW.session_id AND prior_failure IS NULL;
 RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION creation_push.remember_failure() FROM PUBLIC;
-- A process event may be uploaded after the second desktop acknowledgement.
CREATE OR REPLACE FUNCTION creation_push.refresh_restart() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
 UPDATE creation_push.queue q SET revision=q.revision+1
 FROM public.petwins_creation_sessions s
 WHERE q.session_id=s.session_id AND NOT q.held AND s.device_id=NEW.device_id
 AND s.user_id=NEW.user_id AND s.created_at>now()-interval '14 days'
 AND s.created_at<=to_timestamp(NEW.occurred_at_ms/1000.0)
 AND EXISTS (SELECT FROM public.petwins_creation_events e WHERE e.session_id=s.session_id
   AND e.event_type='creation_completion_runtime_observed'
   AND e.created_at>=to_timestamp(NEW.occurred_at_ms/1000.0));
 IF FOUND THEN PERFORM pg_notify('petwins_creation_changed',''); END IF;
 RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION creation_push.refresh_restart() FROM PUBLIC;
RESET ROLE;
GRANT SELECT(session_id,event_type,created_at) ON public.petwins_creation_events TO petwins_creation_writer;
CREATE OR REPLACE TRIGGER creation_push_remember_failure AFTER UPDATE OF status ON public.petwins_creation_sessions
 FOR EACH ROW WHEN (OLD.status IN ('failed','partial_failed') AND OLD.status IS DISTINCT FROM NEW.status)
 EXECUTE FUNCTION creation_push.remember_failure();
CREATE OR REPLACE TRIGGER creation_push_restart AFTER INSERT ON public.petwins_app_analytics_events
 FOR EACH ROW WHEN (NEW.event_type IN ('app.process_started','app.process_ended') AND NEW.user_id IS NOT NULL
 AND NEW.device_id<>'' AND NEW.occurred_at_ms IS NOT NULL)
 EXECUTE FUNCTION creation_push.refresh_restart();
CREATE OR REPLACE TRIGGER creation_push_arrival AFTER INSERT ON public.petwins_creation_events
 FOR EACH ROW WHEN (NEW.created_at>now()-interval '14 days' AND
 (NEW.event_type IN ('creation_native_job_failed','creation_native_job_completed','creation_completion_failed','creation_completion_runtime_started')
 OR (NEW.event_type='creation_completion_runtime_observed' AND
 (NEW.metadata_json#>>'{runtimePreparation,phase}' IN ('await_ack','ready','failed')
 OR NEW.status='failed' OR NEW.metadata_json#>>'{runtimePreparation,native,failed}'='true'))))
 EXECUTE FUNCTION creation_push.enqueue();
CREATE OR REPLACE TRIGGER creation_push_formal AFTER INSERT ON public.petwins_pets
 FOR EACH ROW WHEN (NEW.first_device_local_pet_id IS NOT NULL AND NEW.first_device_id IS NOT NULL)
 EXECUTE FUNCTION creation_push.formal_link();
CREATE OR REPLACE TRIGGER creation_push_local AFTER UPDATE OF local_pet_id ON public.petwins_creation_sessions
 FOR EACH ROW WHEN (OLD.local_pet_id IS DISTINCT FROM NEW.local_pet_id AND NEW.local_pet_id IS NOT NULL AND NEW.created_at>now()-interval '14 days')
 EXECUTE FUNCTION creation_push.enqueue();
COMMIT;
