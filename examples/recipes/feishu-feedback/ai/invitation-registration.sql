-- Install once with psql -v ON_ERROR_STOP=1 -v reader=<existing read-only login>.
-- Only the redemption ID and the decision cross into the reporting role.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';
SET LOCAL search_path = pg_catalog;
CREATE SCHEMA IF NOT EXISTS petwins_invitation_reports;
CREATE OR REPLACE VIEW petwins_invitation_reports.registration
WITH (security_barrier = true) AS
WITH events AS (
  -- Admin-created signups carry the new subject in traits, not the admin actor.
  SELECT CASE WHEN payload->>'action' = 'user_signedup'
              THEN coalesce(nullif(payload#>>'{traits,user_id}', ''), payload->>'actor_id')
              ELSE payload->>'actor_id' END AS subject,
         payload->>'action' AS action, created_at
  FROM auth.audit_log_entries
  WHERE payload->>'action' IN ('user_signedup', 'login')
), first_events AS (
  SELECT subject, min(created_at) FILTER (WHERE action = 'user_signedup') AS registered,
         min(created_at) FILTER (WHERE action = 'login') AS first_login
  FROM events GROUP BY subject
)
SELECT r.id AS redemption_id,
       CASE
         WHEN oauth.operation IS NOT NULL THEN oauth.operation = 'register'
         WHEN u.primary_provider NOT IN ('phone', 'email') THEN NULL
         WHEN e.first_login < r.redeemed_at THEN false
         WHEN e.registered < r.redeemed_at AND r.redeemed_at < e.first_login THEN true
         ELSE NULL
       END AS signup
FROM public.petwins_invitation_redemptions r
JOIN public.petwins_users u ON u.id = r.user_id
LEFT JOIN first_events e ON e.subject = r.user_id::text
LEFT JOIN LATERAL (
  -- Only one completed callback for this device and account can identify the operation.
  SELECT min(s.result_json->>'_loginOperation') AS operation
  FROM public.petwins_oauth_login_states s
  WHERE s.status = 'completed' AND s.device_id = r.device_id
    AND s.provider IN ('wechat', 'apple')
    AND s.callback_consumed_at <= r.redeemed_at AND r.redeemed_at <= s.completed_at
    AND s.result_json#>>'{user,userId}' = r.user_id::text
    AND s.result_json->>'_loginOperation' IN ('register', 'login')
  HAVING count(*) = 1
) oauth ON true
WHERE r.context = 'auth';
GRANT USAGE ON SCHEMA petwins_invitation_reports TO :"reader";
GRANT SELECT ON petwins_invitation_reports.registration TO :"reader";
COMMIT;
