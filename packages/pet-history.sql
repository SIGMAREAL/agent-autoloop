CREATE OR REPLACE VIEW creation_push.pet_history AS
SELECT s.session_id,s.pet_name,s.created_at,s.user_id,s.device_id,s.local_pet_id,
       history.created_total,history.prior_created,history.created_day,history.ordinal,inventory.owned_total,journey.evidence AS journey,s.status
FROM public.petwins_creation_sessions s
JOIN public.petwins_users u ON u.id=s.user_id AND u.account_state='active' AND u.deleted_at IS NULL
CROSS JOIN LATERAL (
 SELECT count(*)::int created_total,
        (count(*) FILTER (WHERE p.created_at<s.created_at))::int prior_created,
        (count(*) FILTER (WHERE (p.created_at AT TIME ZONE 'Asia/Shanghai')::date=(s.created_at AT TIME ZONE 'Asia/Shanghai')::date))::int created_day,
        CASE WHEN count(*) FILTER (WHERE p.matches)=1
             THEN (max(p.position) FILTER (WHERE p.matches))::int END ordinal
 FROM (
   SELECT p.created_at,row_number() OVER(ORDER BY p.created_at,p.id) AS position,
          p.first_device_id=s.device_id AND p.first_device_local_pet_id=s.local_pet_id
          AND nullif(s.local_pet_id::text,'') IS NOT NULL AND nullif(s.device_id,'') IS NOT NULL
          AND p.created_at>=s.created_at AS matches
   FROM public.petwins_pets p WHERE p.creator_user_id=s.user_id
 ) p
) history
CROSS JOIN LATERAL (
 SELECT count(*)::int owned_total FROM public.petwins_pets p
 WHERE p.owner_user_id=s.user_id AND p.deleted_at IS NULL
) inventory
CROSS JOIN LATERAL (
 -- Never count telemetry samples (or the client's resettable attempt counter) as attempts.
 WITH events AS (
   SELECT created_at,event_type,status,step, nullif(metadata_json->>'operationId','') op,
          nullif(metadata_json->>'requestId','') req,metadata_json->'runtimePreparation' prep
   FROM public.petwins_creation_events
   WHERE session_id=s.session_id AND user_id=s.user_id AND device_id=s.device_id
 ), arrivals AS (
   SELECT op,req,min(created_at) started,max(created_at) last_seen,
          min(created_at) FILTER(WHERE event_type='creation_completion_runtime_observed' AND prep->>'phase'='ready') ready,
          bool_or(prep->>'phase'='await_ack') waiting,
          bool_or(status='failed' OR prep->>'phase'='failed' OR prep#>>'{native,failed}'='true') failed
   FROM events WHERE (event_type IN ('creation_completion_runtime_started','creation_completion_runtime_observed')
    OR (event_type='creation_completion_failed' AND step='runtime'))
   AND req IS NOT NULL GROUP BY op,req
 ), ordered AS (
   SELECT *,lag(last_seen) OVER (PARTITION BY op ORDER BY started,req) previous FROM arrivals
 ), processes AS (
   SELECT event_type,app_session_id,to_timestamp(occurred_at_ms/1000.0) t
   FROM public.petwins_app_analytics_events
   WHERE device_id=s.device_id AND device_id<>'' AND user_id=s.user_id
   AND event_type IN ('app.process_ended','app.process_started')
   AND received_at BETWEEN s.created_at AND s.created_at+interval '14 days'
 )
 SELECT jsonb_build_object(
   'native_at',(SELECT min(created_at) FROM events WHERE event_type='creation_native_job_completed' AND status='completed'),
   'native_failure',(SELECT min(created_at) FROM events WHERE event_type='creation_native_job_failed' AND status='failed'),
   'completion_failure',(SELECT max(created_at) FROM events WHERE event_type='creation_completion_failed' AND step IS DISTINCT FROM 'runtime' AND status='failed'),
   'prior_failure',(SELECT 'failed' FROM events WHERE status='failed' AND step='generating_images' AND s.status='completed' LIMIT 1),
   'retried_images',(SELECT count(*) FROM (SELECT view_key FROM public.petwins_creation_image_attempts
       WHERE session_id=s.session_id GROUP BY view_key HAVING count(*)>1) repeated),
   'attempts',(SELECT jsonb_agg(jsonb_build_object(
     'start',a.started,'waiting',a.waiting,'failed',a.failed,'ready',a.ready,
     'restarted',a.op IS NOT NULL AND a.previous IS NOT NULL AND EXISTS(
       SELECT FROM processes x JOIN processes y ON x.t<y.t AND x.app_session_id<>y.app_session_id
       WHERE x.event_type='app.process_ended' AND y.event_type='app.process_started'
       AND x.t>=a.previous AND y.t<=a.started)
   ) ORDER BY a.started,a.req) FROM ordered a)
 ) evidence
) journey;
