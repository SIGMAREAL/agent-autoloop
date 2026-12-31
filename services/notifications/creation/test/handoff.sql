-- Verify that a live card from the previous sender receives its terminal update, never another POST.
INSERT INTO public.petwins_creation_sessions(session_id,status) VALUES('onboarding:handoff','completed');
SELECT json_build_object('pin',pin,'started',floor(extract(epoch from now())*1000)-120000,
 'cards',json_build_array(json_build_object('key',left(encode(sha256(convert_to(pin,'UTF8')||decode('00','hex')||convert_to('onboarding:handoff','UTF8')),'hex'),40),
 'ref','om_existing','status','running'))) AS snapshot FROM creation_push.binding \gset
\ir ../handoff.sql
DO $$
BEGIN
 IF NOT EXISTS(SELECT FROM creation_push.pending WHERE ref='om_existing' AND status='completed' AND delivered='running')
 THEN RAISE EXCEPTION 'missing takeover'; END IF;
END $$;
