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
