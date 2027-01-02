-- For an empty, isolated database only.
CREATE TABLE public.petwins_creation_sessions (
 session_id text primary key, user_id uuid default gen_random_uuid(), device_id text default 'dev',
 status text default 'running', created_at timestamptz default now(),completed_at timestamptz,
 phase text, pet_name text default '【服务端验收】小猫',breed text default '模拟数据',approved_breed text
);
CREATE TABLE public.petwins_creation_events(session_id text,metadata_json jsonb);
CREATE TABLE public.petwins_creation_workflow_runs(session_id text);
CREATE TABLE public.petwins_web_creation_origins(session_id text);
CREATE TABLE public.petwins_analytics_user_flags(user_id uuid,is_test boolean);
CREATE TABLE public.petwins_app_analytics_events(device_id text,event_type text,app_version text,platform text,properties_json jsonb,received_at timestamptz);
INSERT INTO public.petwins_creation_sessions(session_id) VALUES('onboarding:old');
ALTER TABLE public.petwins_creation_sessions ADD image_total integer,ADD image_completed integer,ADD image_failed integer;
ALTER TABLE public.petwins_app_analytics_events ADD user_id uuid;
ALTER TABLE public.petwins_creation_events ADD step text,ADD error_code text,ADD status text,ADD created_at timestamptz;
CREATE TABLE public.petwins_users(id uuid primary key,created_at timestamptz);
CREATE TABLE public.petwins_creation_reference_images(session_id text,user_id uuid,status text,role text,source_index int,storage_key text,created_at timestamptz);
CREATE TABLE public.petwins_invitation_redemptions(id uuid,invitation_code_id uuid,user_id uuid,redeemed_at timestamptz,context text);
CREATE TABLE public.petwins_invitation_codes(id uuid,code text,batch_label text);
CREATE TABLE public.petwins_user_channel_sessions(user_id uuid,active_device_id text,identity_provider text,activated_at timestamptz);
CREATE TABLE public.petwins_oauth_login_states(device_id text,provider text,result_json jsonb,completed_at timestamptz,status text);
CREATE SCHEMA auth;
CREATE TABLE auth.audit_log_entries(payload jsonb,created_at timestamptz);
CREATE SCHEMA petwins_invitation_reports;
CREATE TABLE petwins_invitation_reports.registration(redemption_id uuid,signup boolean);
CREATE TABLE public.petwins_creation_image_tasks(session_id text,status text,error_code text,updated_at timestamptz);
ALTER TABLE public.petwins_users ADD primary_provider text, ADD email text, ADD phone text, ADD avatar_url text, ADD account_state text default 'active', ADD deleted_at timestamptz;
CREATE TABLE public.petwins_user_identities(user_id uuid,provider text,phone text,email text,released_at timestamptz);
ALTER TABLE public.petwins_creation_sessions ADD local_pet_id text;
CREATE TABLE public.petwins_pets(id uuid primary key DEFAULT gen_random_uuid(),creator_user_id uuid,owner_user_id uuid,first_device_id text,first_device_local_pet_id text,created_at timestamptz,deleted_at timestamptz);
ALTER TABLE public.petwins_creation_events ADD event_type text,ADD user_id uuid,ADD device_id text;
ALTER TABLE public.petwins_app_analytics_events ADD occurred_at_ms bigint,ADD app_session_id text;
CREATE TABLE public.petwins_creation_image_attempts(session_id text,view_key text,attempt_number int,outcome text);
