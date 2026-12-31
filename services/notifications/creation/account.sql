-- Append private profile fields to the pending view without granting account table access.
BEGIN;
SET LOCAL lock_timeout='1500ms';
SET LOCAL statement_timeout='12s';
CREATE OR REPLACE VIEW creation_push.account_details AS
SELECT d.*,u.avatar_url,a.login_provider,
 CASE WHEN a.login_provider='phone' THEN
   coalesce(CASE WHEN u.primary_provider='phone' THEN nullif(u.phone,'') END,i.phone)
 WHEN a.login_provider IN ('apple','web_apple','email') THEN
   coalesce(CASE WHEN u.primary_provider=a.identity_provider THEN nullif(u.email,'') END,i.email)
 END AS login_identifier
FROM creation_push.details d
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
COMMIT;
