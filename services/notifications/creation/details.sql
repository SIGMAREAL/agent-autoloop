-- Apply after install.sql. Only pending notifications are readable by the sender.
BEGIN;
SET LOCAL lock_timeout='1500ms';
SET LOCAL statement_timeout='12s';
ALTER TABLE creation_push.queue ADD rendered text, ADD drag_seen boolean NOT NULL DEFAULT false;
GRANT UPDATE(rendered) ON creation_push.queue TO petwins_creation_delivery;

-- A historical preview can select one session from this owner-only view without touching the live queue.
CREATE VIEW creation_push.details AS
SELECT s.session_id,s.user_id,s.pet_name,s.status,s.phase,s.created_at,s.completed_at,
 coalesce(nullif(s.approved_breed,''),s.breed) breed,s.image_completed,s.image_total,s.image_failed,
 u.created_at registered_at,
 EXISTS(SELECT FROM public.petwins_creation_sessions prev
   WHERE prev.user_id=s.user_id AND prev.created_at<s.created_at
   AND prev.session_id NOT LIKE 'pet-sync:%' AND prev.phase IS DISTINCT FROM 'account_pet_local_sync_completed'
   AND NOT EXISTS(SELECT FROM public.petwins_creation_events e WHERE e.session_id=prev.session_id AND e.metadata_json->>'skippedForAccountSync'='true')
   AND (prev.session_id LIKE 'onboarding:%' OR EXISTS(SELECT FROM public.petwins_creation_workflow_runs w WHERE w.session_id=prev.session_id)
      OR EXISTS(SELECT FROM public.petwins_web_creation_origins o WHERE o.session_id=prev.session_id))) AS prior,
 login.provider,login.basis,invite.code,invite.batch,invite.signup,invite.context,
 device.app_version,device.platform,device.os,source.distribution,
 pic.reference_key,fail.step,fail.error_code,drag.first_drag,drag.drag_count
FROM public.petwins_creation_sessions s
LEFT JOIN public.petwins_users u ON u.id=s.user_id
LEFT JOIN LATERAL (
 SELECT * FROM (
   SELECT nullif(identity_provider,'') provider,activated_at at_time,'device' basis
   FROM public.petwins_user_channel_sessions
   WHERE user_id=s.user_id AND active_device_id=s.device_id AND activated_at<=s.created_at
   UNION ALL
   SELECT provider,completed_at,'device' FROM public.petwins_oauth_login_states
   WHERE device_id=s.device_id AND status='completed' AND completed_at<=s.created_at
     AND result_json#>>'{user,userId}'=s.user_id::text
   UNION ALL
   SELECT payload#>>'{traits,provider}',created_at,'account' FROM auth.audit_log_entries
   WHERE payload->>'action'='login' AND payload->>'actor_id'=s.user_id::text AND created_at<=s.created_at
 ) evidence WHERE provider IS NOT NULL ORDER BY (basis='device') DESC,at_time DESC LIMIT 1
) login ON true
LEFT JOIN LATERAL (
 SELECT c.code,c.batch_label batch,v.signup,r.context
 FROM public.petwins_invitation_redemptions r
 JOIN public.petwins_invitation_codes c ON c.id=r.invitation_code_id
 LEFT JOIN petwins_invitation_reports.registration v ON v.redemption_id=r.id
 WHERE r.user_id=s.user_id AND r.redeemed_at<=s.created_at
 ORDER BY v.signup DESC NULLS LAST,r.redeemed_at DESC LIMIT 1
) invite ON true
LEFT JOIN LATERAL (
 SELECT app_version,platform,properties_json#>>'{session,identity,osVersion}' os
 FROM public.petwins_app_analytics_events
 WHERE device_id=s.device_id AND device_id<>'' AND event_type='app.process_heartbeat'
   AND received_at BETWEEN s.created_at-interval '60 minutes' AND s.created_at+interval '5 minutes'
 ORDER BY received_at DESC LIMIT 1
) device ON true
LEFT JOIN LATERAL (
 SELECT coalesce(nullif(properties_json->>'distribution',''),nullif(properties_json->>'distributionChannel',''),
   nullif(properties_json#>>'{session,identity,distribution}','')) distribution
 FROM public.petwins_app_analytics_events
 WHERE device_id=s.device_id AND device_id<>'' AND (user_id IS NULL OR user_id=s.user_id)
   AND received_at BETWEEN s.created_at-interval '60 minutes' AND s.created_at+interval '5 minutes'
   AND coalesce(nullif(properties_json->>'distribution',''),nullif(properties_json->>'distributionChannel',''),
     nullif(properties_json#>>'{session,identity,distribution}','')) IS NOT NULL
 ORDER BY received_at DESC LIMIT 1
) source ON true
LEFT JOIN LATERAL (
 SELECT storage_key reference_key FROM public.petwins_creation_reference_images
 WHERE session_id=s.session_id AND user_id=s.user_id AND status IN ('staged','promoted') AND role IN ('primary','reference')
   AND storage_key LIKE 'creation-orchestrator/%'
 ORDER BY (role='primary') DESC,source_index ASC,created_at LIMIT 1
) pic ON true
LEFT JOIN LATERAL (
 SELECT step,error_code FROM (
   SELECT 'generating_images' AS step,error_code,updated_at AS at_time,0 AS priority
   FROM public.petwins_creation_image_tasks
   WHERE session_id=s.session_id AND status='failed' AND nullif(error_code,'') IS NOT NULL
   UNION ALL
   SELECT step,error_code,created_at,1 FROM public.petwins_creation_events
   WHERE session_id=s.session_id AND status='failed' AND nullif(error_code,'') IS NOT NULL
 ) failures ORDER BY priority,at_time DESC LIMIT 1
) fail ON s.status IN ('failed','partial_failed')
LEFT JOIN LATERAL (
 SELECT min(received_at) first_drag,count(*)::int drag_count FROM public.petwins_app_analytics_events
 WHERE device_id=s.device_id AND device_id<>'' AND event_type='desktop_pet.drag_released'
   AND (user_id=s.user_id OR user_id IS NULL) AND received_at>s.created_at
) drag ON true;
REVOKE ALL ON creation_push.details FROM PUBLIC;
CREATE VIEW creation_push.cards WITH (security_barrier=true) AS
 SELECT p.id,p.revision,p.ref,p.delivered,p.attempted,p.expired,p.delay,q.rendered,d.*
 FROM creation_push.pending p JOIN creation_push.queue q ON p.id=q.id
 JOIN creation_push.details d ON d.session_id=q.session_id;
REVOKE ALL ON creation_push.cards FROM PUBLIC;
GRANT SELECT ON creation_push.cards TO petwins_creation_delivery;

-- A drag is device-level evidence. Only the first such event wakes each eligible message.
GRANT SELECT(session_id,user_id,device_id,created_at) ON public.petwins_creation_sessions TO petwins_creation_writer;
SET LOCAL ROLE petwins_creation_writer;
CREATE FUNCTION creation_push.first_drag() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 UPDATE creation_push.queue q SET drag_seen=true,revision=q.revision+1,retry_at=now()
 FROM public.petwins_creation_sessions s
 WHERE q.session_id=s.session_id AND NOT q.drag_seen AND NOT q.held
 AND s.device_id=NEW.device_id AND (NEW.user_id IS NULL OR NEW.user_id=s.user_id)
 AND s.created_at<NEW.received_at AND s.created_at>now()-interval '14 days';
 IF FOUND THEN PERFORM pg_notify('petwins_creation_changed',''); END IF;
 RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION creation_push.first_drag() FROM PUBLIC;
RESET ROLE;
CREATE TRIGGER creation_push_drag AFTER INSERT ON public.petwins_app_analytics_events
 FOR EACH ROW WHEN (NEW.event_type='desktop_pet.drag_released' AND NEW.device_id<>'') EXECUTE FUNCTION creation_push.first_drag();
CREATE TRIGGER creation_push_progress AFTER UPDATE OF image_completed,image_total,image_failed ON public.petwins_creation_sessions
 FOR EACH ROW WHEN (OLD.status=NEW.status AND (OLD.image_completed,OLD.image_total,OLD.image_failed)
 IS DISTINCT FROM (NEW.image_completed,NEW.image_total,NEW.image_failed)) EXECUTE FUNCTION creation_push.enqueue();
CREATE TRIGGER creation_push_reference AFTER INSERT OR UPDATE OF session_id,storage_key,status ON public.petwins_creation_reference_images
 FOR EACH ROW WHEN (NEW.session_id IS NOT NULL AND NEW.role IN ('primary','reference') AND NEW.status IN ('staged','promoted'))
 EXECUTE FUNCTION creation_push.enqueue();
COMMIT;
