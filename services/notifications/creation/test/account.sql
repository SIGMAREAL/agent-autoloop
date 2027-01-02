-- Only the active login contact may reach the pending card, even on linked accounts.
BEGIN;
INSERT INTO public.petwins_users (id,primary_provider,email,phone,avatar_url)
VALUES (gen_random_uuid(),'phone','other@example.org','+8613800000000','portrait') RETURNING id AS owner \gset
INSERT INTO public.petwins_creation_sessions(session_id,user_id) VALUES ('onboarding:linked',:'owner');
INSERT INTO public.petwins_user_identities(user_id,provider,email,released_at)
VALUES (:'owner','apple','relay@privaterelay.appleid.com',null),(:'owner','apple','old@example.org',now());
SET LOCAL ROLE petwins_creation_delivery;
DO $$
BEGIN
 IF has_table_privilege(current_user,'creation_push.pet_history','select') OR has_table_privilege(current_user,'public.petwins_pets','select')
 OR has_table_privilege(current_user,'creation_push.account_details','select') OR has_table_privilege(current_user,'public.petwins_users','select')
 OR NOT EXISTS (SELECT FROM creation_push.cards WHERE session_id='onboarding:linked' AND login_identifier='+8613800000000' AND avatar_url='portrait')
 THEN RAISE EXCEPTION 'bad fallback or privileges'; END IF;
END $$;
RESET ROLE;
INSERT INTO public.petwins_user_channel_sessions VALUES (:'owner','dev','web_apple',now()-interval '1 second');
DO $$
BEGIN
 IF NOT EXISTS (SELECT FROM creation_push.cards WHERE session_id='onboarding:linked' AND login_identifier='relay@privaterelay.appleid.com')
 THEN RAISE EXCEPTION 'wrong linked login'; END IF;
 UPDATE public.petwins_user_channel_sessions SET identity_provider='wechat';
 IF NOT EXISTS (SELECT FROM creation_push.cards WHERE session_id='onboarding:linked' AND login_identifier IS NULL)
 THEN RAISE EXCEPTION 'mixed channel'; END IF;
 UPDATE public.petwins_users SET deleted_at=now();
 UPDATE public.petwins_user_channel_sessions SET identity_provider='phone';
 IF NOT EXISTS (SELECT FROM creation_push.cards WHERE session_id='onboarding:linked' AND login_identifier IS NULL AND avatar_url IS NULL AND created_total IS NULL)
 THEN RAISE EXCEPTION 'deleted account details'; END IF;
END $$;
ROLLBACK;

-- Restores, transfers, deletion and retries must not inflate the account's ordinal.
BEGIN;
INSERT INTO public.petwins_users(id) VALUES(gen_random_uuid()) RETURNING id AS who \gset
INSERT INTO public.petwins_creation_sessions(session_id,user_id,created_at,local_pet_id) VALUES
 ('onboarding:ordinal',:'who','2026-04-01 16:00:00+00','local'),
 ('pet-sync:restored',:'who','2026-04-01 16:00:01+00','earlier');
INSERT INTO public.petwins_pets(creator_user_id,owner_user_id,created_at,first_device_id,first_device_local_pet_id,deleted_at)
 VALUES (:'who',:'who','2026-04-01 15:59:00+00','dev','earlier',now()),
 (:'who',gen_random_uuid(),'2026-04-01 15:59:25+00','dev','transferred',null),
 (gen_random_uuid(),:'who','2026-04-01 16:00:02+00','dev','adopted',null),
 (:'who',:'who','2026-04-01 16:01:00+00','dev','local',null);
DO $$
BEGIN
 IF NOT EXISTS (SELECT FROM creation_push.pet_history WHERE session_id='onboarding:ordinal'
   AND created_total=3 AND prior_created=2 AND ordinal=3 AND owned_total=2 AND created_day=1)
 THEN RAISE EXCEPTION 'wrong day or inventory'; END IF;
 INSERT INTO public.petwins_pets(creator_user_id,owner_user_id,created_at,first_device_id,first_device_local_pet_id)
 SELECT user_id,user_id,created_at+interval '3 minutes',device_id,local_pet_id
 FROM public.petwins_creation_sessions WHERE session_id='onboarding:ordinal';
 IF EXISTS (SELECT FROM creation_push.pet_history WHERE session_id='onboarding:ordinal' AND ordinal IS NOT NULL)
 THEN RAISE EXCEPTION 'ambiguous local binding'; END IF;
END $$;
ROLLBACK;

-- Completion failures are separate events, often with a copy of the last runtime observation.
BEGIN;
INSERT INTO public.petwins_users(id) VALUES(gen_random_uuid()) RETURNING id AS who \gset
INSERT INTO public.petwins_creation_sessions(session_id,user_id,status) VALUES('onboarding:retry',:'who','completed');
INSERT INTO public.petwins_creation_events(session_id,user_id,device_id,event_type,step,metadata_json,status,created_at)
VALUES ('onboarding:retry',:'who','dev','creation_completion_failed','runtime','{"requestId":"first","operationId":"op","runtimePreparation":{"phase":"await_ack"}}','failed',now()),
 ('onboarding:retry',:'who','dev','creation_completion_runtime_observed','runtime','{"requestId":"second","operationId":"op","runtimePreparation":{"phase":"ready"}}','info',now()+interval '1 minute');
INSERT INTO public.petwins_creation_image_attempts VALUES
 ('onboarding:retry','profile',1,'failed'),('onboarding:retry','profile',2,'succeeded');
SET LOCAL ROLE petwins_creation_delivery;
DO $$
BEGIN
 IF has_table_privilege(current_user,'public.petwins_creation_events','SELECT') OR
 NOT EXISTS(SELECT FROM creation_push.cards WHERE session_id='onboarding:retry'
   AND journey#>>'{attempts,0,failed}'='true' AND journey#>>'{attempts,1,ready}' IS NOT NULL
   AND journey->>'retried_images'='1' AND journey::text NOT LIKE '%requestId%')
 THEN RAISE EXCEPTION 'lost failure, retry or permissions'; END IF;
END $$;
ROLLBACK;
