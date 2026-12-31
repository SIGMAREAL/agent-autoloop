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
 IF has_table_privilege(current_user,'creation_push.account_details','select') OR has_table_privilege(current_user,'public.petwins_users','select')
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
 IF NOT EXISTS (SELECT FROM creation_push.cards WHERE session_id='onboarding:linked' AND login_identifier IS NULL AND avatar_url IS NULL)
 THEN RAISE EXCEPTION 'deleted account details'; END IF;
END $$;
ROLLBACK;
