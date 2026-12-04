"""Fixed read-only production snapshot. No SQL, credentials or shell from chat input."""
import json
import os
from pathlib import Path
import subprocess
from urllib.parse import unquote, urlsplit

role = json.loads(Path('/etc/petwins/host-role.json').read_text())
assert role['role'] == 'production'
config = json.loads(Path('/opt/petwins/deploy/release-host.json').read_text())
api, = json.loads(subprocess.check_output(['docker', 'inspect', config['production']['api']['container']]))
env = dict(item.split('=', 1) for item in api['Config']['Env'])
assert api['State']['Running'] and env['PETWINS_BACKEND_ENV'] == 'production'
dsn = urlsplit(env['DATABASE_URL'])
postgres, = json.loads(subprocess.check_output(['docker', 'inspect', config['postgresContainer']]))
assert any(dsn.hostname == n.get('IPAddress') or dsn.hostname in (n.get('Aliases') or [])
           for n in postgres['NetworkSettings']['Networks'].values())
query = """
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout='25s';
WITH bounds AS (
 SELECT current_timestamp AS at,
        date_trunc('day',current_timestamp AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai' AS start
), cohort AS (
 SELECT COALESCE(u.merged_into_user_id,u.id) AS id,u.id AS source_id,min(s.created_at) AS created_at
 FROM public.petwins_users u JOIN public.petwins_creation_sessions s
 ON s.user_id=u.id OR (s.user_id IS NULL AND EXISTS (
   SELECT 1 FROM public.petwins_app_devices d WHERE d.device_id=s.device_id AND d.user_id=u.id))
 LEFT JOIN public.petwins_analytics_user_flags flags ON flags.user_id=u.id
 CROSS JOIN bounds b
 WHERE NOT COALESCE(flags.is_test,false) AND s.created_at >= b.start AND s.created_at <= b.at
 GROUP BY u.id,u.merged_into_user_id
), sessions AS (
 SELECT DISTINCT c.id AS user_id,s.session_id,s.local_pet_id,s.device_id,s.pet_name,s.created_at
 FROM cohort c JOIN public.petwins_creation_sessions s
 ON s.user_id=c.source_id OR s.user_id=c.id OR
    (s.user_id IS NULL AND EXISTS (SELECT 1 FROM public.petwins_app_devices d
      WHERE d.device_id=s.device_id AND d.user_id IN(c.id,c.source_id)))
 CROSS JOIN bounds b WHERE s.created_at >= b.start AND s.created_at <= b.at
), user_devices AS (
 SELECT user_id,device_id FROM sessions WHERE device_id <> ''
 UNION SELECT c.id,d.device_id FROM cohort c JOIN public.petwins_app_devices d ON d.user_id IN(c.id,c.source_id)
), devices AS (SELECT DISTINCT device_id FROM user_devices)
SELECT jsonb_build_object(
 'at',b.at,
 'users',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',c.id,'createdAt',c.created_at)) FROM cohort c),'[]'::jsonb),
 'sessions',COALESCE((SELECT jsonb_agg(jsonb_build_object('userId',s.user_id,'sessionId',s.session_id,'localPetId',s.local_pet_id,'deviceId',s.device_id,'petName',s.pet_name,'createdAt',s.created_at)) FROM sessions s),'[]'::jsonb),
 'devices',COALESCE((SELECT jsonb_agg(jsonb_build_object('userId',d.user_id,'deviceId',d.device_id)) FROM user_devices d),'[]'::jsonb),
 'drags',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',e.device_id||':'||COALESCE(NULLIF(e.event_id,''),e.id::text),'deviceId',e.device_id,'receivedAt',e.received_at))
   FROM public.petwins_app_analytics_events e JOIN devices d ON e.device_id=d.device_id
   WHERE e.event_type='desktop_pet.drag_released' AND e.received_at >= b.start AND e.received_at <= b.at),'[]'::jsonb),
 'identities',COALESCE((SELECT jsonb_agg(jsonb_build_object('deviceId',d.device_id,'osVersion',os.version,'platform',os.platform,'appVersion',app.version))
   FROM devices d
   LEFT JOIN LATERAL (SELECT e.properties_json #>> '{session,identity,osVersion}' AS version,e.platform
     FROM public.petwins_app_analytics_events e WHERE e.device_id=d.device_id AND e.received_at >= b.start AND e.received_at <= b.at
       AND NULLIF(e.properties_json #>> '{session,identity,osVersion}','') IS NOT NULL
     ORDER BY e.received_at DESC,e.id DESC LIMIT 1) os ON true
   LEFT JOIN LATERAL (SELECT e.app_version AS version FROM public.petwins_app_analytics_events e
     WHERE e.device_id=d.device_id AND e.received_at >= b.start AND e.received_at <= b.at AND COALESCE(e.app_version,'')<>''
     ORDER BY e.received_at DESC,e.id DESC LIMIT 1) app ON true),'[]'::jsonb))
FROM bounds b;
ROLLBACK;
"""
result = subprocess.run(
    ['docker', 'exec', '-i', '-e', 'PGPASSWORD', postgres['Id'], 'psql', '-h', '127.0.0.1',
     '-XAtq', '-v', 'ON_ERROR_STOP=1',
     '-U', unquote(dsn.username), '-d', unquote(dsn.path[1:])],
    input=query.encode(), capture_output=True, timeout=32,
    env={**os.environ, 'PGPASSWORD': unquote(dsn.password)})
if result.returncode != 0:
    raise RuntimeError('readonly_ops_query_failed')
print(json.dumps(json.loads(result.stdout)))
