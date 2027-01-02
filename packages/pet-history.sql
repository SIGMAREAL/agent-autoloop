CREATE OR REPLACE VIEW creation_push.pet_history AS
SELECT s.session_id,s.pet_name,s.created_at,s.user_id,s.device_id,s.local_pet_id,
       history.created_total,history.prior_created,history.created_day,history.ordinal,inventory.owned_total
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
) inventory;
