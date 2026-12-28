"""Production reads use an actual unprivileged login, never SET ROLE on an admin session."""
import json
import re
import subprocess
from pathlib import Path
from urllib.parse import urlsplit

def active_container(config):
    state = config.get('activeAPIState')
    if not state:
        return config['production']['api']['container']
    port = int(json.loads(Path(state).read_text())['candidatePort'])
    assert 0 < port <= 65535
    # The deploy-only state may lack a name, and the previous API can still be running.
    name, = subprocess.check_output(
        ['docker', 'ps', '--filter', 'label=com.petwins.release.candidate=1',
         '--filter', f'publish={port}', '--format', '{{.Names}}'], text=True, timeout=10).splitlines()
    return name

request = OPS_REQUEST
reader = request['readonlyRole']
assert re.fullmatch(r'[a-z_][a-z0-9_]{0,62}', reader)
assert json.loads(Path('/etc/petwins/host-role.json').read_text())['role'] == 'production'
config = json.loads(Path('/opt/petwins/deploy/release-host.json').read_text())
api, = json.loads(subprocess.check_output(['docker', 'inspect', active_container(config)]))
env = dict(item.split('=', 1) for item in api['Config']['Env'])
assert api['State']['Running'] and env['PETWINS_BACKEND_ENV'] == 'production'
dsn = urlsplit(env['DATABASE_URL'])
postgres, = json.loads(subprocess.check_output(['docker', 'inspect', config['postgresContainer']]))
assert any(dsn.hostname == n.get('IPAddress') or dsn.hostname in (n.get('Aliases') or [])
           for n in postgres['NetworkSettings']['Networks'].values())

guard = """
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout='25s';
SET LOCAL lock_timeout='2s';
DO $ops_guard$ BEGIN
 IF current_user <> session_user OR current_user <> 'OPS_READER'
 OR EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND
   (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls))
 OR EXISTS (SELECT 1 FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.member WHERE r.rolname=current_user)
 OR EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
   WHERE n.nspname='public' AND c.relkind IN ('r','v','m','p','f') AND
    (has_table_privilege(current_user,c.oid,'INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER') OR
     has_any_column_privilege(current_user,c.oid,'INSERT,UPDATE')))
 THEN RAISE EXCEPTION 'ops_readonly_role_required'; END IF;
END $ops_guard$;
""".replace('OPS_READER', reader)

cohort_sql = """
WITH bounds AS (
 SELECT current_timestamp AS at,OPS_START AS start,OPS_END AS finish
), cohort AS (
 SELECT COALESCE(u.merged_into_user_id,u.id) AS id,u.id AS source_id,min(s.created_at) AS created_at
 FROM public.petwins_users u JOIN public.petwins_creation_sessions s
 ON s.user_id=u.id OR (s.user_id IS NULL AND EXISTS (
   SELECT 1 FROM public.petwins_app_devices d WHERE d.device_id=s.device_id AND d.user_id=u.id))
 LEFT JOIN public.petwins_analytics_user_flags flags ON flags.user_id=u.id CROSS JOIN bounds b
 WHERE NOT COALESCE(flags.is_test,false) AND s.session_id NOT LIKE 'pet-sync:%'
   AND s.created_at >= b.start AND s.created_at < b.finish
 GROUP BY u.id,u.merged_into_user_id
), sessions AS (
 SELECT DISTINCT c.id AS user_id,s.session_id,s.local_pet_id,s.device_id,s.pet_name,s.created_at,s.status,s.species,s.breed
 FROM cohort c JOIN public.petwins_creation_sessions s
 ON s.user_id=c.source_id OR s.user_id=c.id OR (s.user_id IS NULL AND EXISTS (
   SELECT 1 FROM public.petwins_app_devices d WHERE d.device_id=s.device_id AND d.user_id IN(c.id,c.source_id)))
 CROSS JOIN bounds b WHERE s.session_id NOT LIKE 'pet-sync:%' AND s.created_at >= b.start AND s.created_at < b.finish
)
"""
identity_joins = """
   LEFT JOIN LATERAL (SELECT e.properties_json #>> '{session,identity,osVersion}' AS version,e.platform
     FROM public.petwins_app_analytics_events e WHERE e.device_id=d.device_id AND e.received_at >= b.start AND e.received_at < b.finish
       AND NULLIF(e.properties_json #>> '{session,identity,osVersion}','') IS NOT NULL
     ORDER BY e.received_at DESC,e.id DESC LIMIT 1) os ON true
   LEFT JOIN LATERAL (SELECT e.app_version AS version FROM public.petwins_app_analytics_events e
     WHERE e.device_id=d.device_id AND e.received_at >= b.start AND e.received_at < b.finish AND COALESCE(e.app_version,'')<>''
     ORDER BY e.received_at DESC,e.id DESC LIMIT 1) app ON true
   LEFT JOIN LATERAL (SELECT COALESCE(NULLIF(e.properties_json->>'distribution',''),NULLIF(e.properties_json->>'distributionChannel',''),NULLIF(e.properties_json #>> '{session,identity,distribution}','')) AS distribution,e.received_at
     FROM public.petwins_app_analytics_events e WHERE e.device_id=d.device_id AND e.received_at >= b.start AND e.received_at < b.finish
       AND COALESCE(NULLIF(e.properties_json->>'distribution',''),NULLIF(e.properties_json->>'distributionChannel',''),NULLIF(e.properties_json #>> '{session,identity,distribution}','')) IS NOT NULL
     ORDER BY e.received_at DESC,e.id DESC LIMIT 1) channel ON true"""
report = cohort_sql + """, intents AS (
 SELECT user_id,device_id,COALESCE(NULLIF(local_pet_id,''),session_id) AS pet_key,min(created_at) AS created_at
 FROM sessions GROUP BY 1,2,3
), user_devices AS (
 SELECT user_id,device_id FROM sessions WHERE device_id <> ''
 UNION SELECT c.id,d.device_id FROM cohort c JOIN public.petwins_app_devices d ON d.user_id IN(c.id,c.source_id)
), devices AS (SELECT DISTINCT device_id FROM user_devices)
SELECT jsonb_build_object(
 'at',b.at,'range',jsonb_build_object('from',b.start,'to',b.finish),
 'users',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',c.id,'createdAt',c.created_at)) FROM cohort c),'[]'::jsonb),
 'sessions',COALESCE((SELECT jsonb_agg(jsonb_build_object('userId',s.user_id,'sessionId',s.session_id,'localPetId',s.local_pet_id,'deviceId',s.device_id,'petName',s.pet_name,'createdAt',s.created_at)) FROM sessions s),'[]'::jsonb),
 'devices',COALESCE((SELECT jsonb_agg(jsonb_build_object('userId',d.user_id,'deviceId',d.device_id)) FROM user_devices d),'[]'::jsonb),
 'dragStats',COALESCE((SELECT jsonb_agg(jsonb_build_object('userId',i.user_id,'deviceId',i.device_id,'petKey',i.pet_key,'count',x.count,'lastAt',x.last_at))
   FROM intents i LEFT JOIN LATERAL (SELECT count(DISTINCT COALESCE(NULLIF(e.event_id,''),e.id::text)) AS count,max(e.received_at) AS last_at
     FROM public.petwins_app_analytics_events e WHERE e.device_id=i.device_id AND e.event_type='desktop_pet.drag_released'
       AND e.received_at > i.created_at AND e.received_at >= b.start AND e.received_at < b.finish) x ON true),'[]'::jsonb),
 'identities',COALESCE((SELECT jsonb_agg(jsonb_build_object('deviceId',d.device_id,'osVersion',os.version,'platform',os.platform,'appVersion',app.version,'distribution',channel.distribution,'distributionObservedAt',channel.received_at))
   FROM devices d
""" + identity_joins + """),'[]'::jsonb))
FROM bounds b
"""

# This query returns only counts, calendar dates and fixed distribution buckets.
stats = cohort_sql + """, registrations AS (
 SELECT u.id,u.created_at FROM public.petwins_users u CROSS JOIN bounds b
 LEFT JOIN public.petwins_analytics_user_flags f ON f.user_id=u.id
 WHERE u.created_at >= b.start AND u.created_at < b.finish AND u.account_state='active'
 AND u.deleted_at IS NULL AND u.merged_into_user_id IS NULL AND NOT COALESCE(f.is_test,false)
), creations AS (
 SELECT s.user_id,s.device_id,s.created_at,
 EXISTS (SELECT FROM public.petwins_app_analytics_events e WHERE e.device_id=s.device_id
   AND e.event_type='desktop_pet.drag_released' AND e.received_at>s.created_at AND e.received_at<b.finish) AS dragged
 FROM sessions s CROSS JOIN bounds b
), distribution AS (
 SELECT d.device_id, CASE
 WHEN x.code IN ('官网','website','direct','standalone') THEN 'website'
 WHEN x.code IN ('应用商店','app store','app-store','appstore','mas') THEN 'app-store'
 WHEN x.code IS NULL OR x.code IN ('unknown','未上报') THEN 'unknown' ELSE 'other' END AS channel
 FROM (SELECT DISTINCT device_id FROM creations) d CROSS JOIN bounds b
 LEFT JOIN LATERAL (
   SELECT lower(trim(v.code)) AS code FROM public.petwins_app_analytics_events e
   CROSS JOIN LATERAL (SELECT COALESCE(NULLIF(e.properties_json->>'distribution',''),
     NULLIF(e.properties_json->>'distributionChannel',''),NULLIF(e.properties_json #>> '{session,identity,distribution}','')) code) v
   WHERE e.device_id=d.device_id AND e.received_at>=b.start AND e.received_at<b.finish AND v.code IS NOT NULL
   ORDER BY e.received_at DESC,e.id DESC LIMIT 1
 ) x ON true
), channels AS (
 SELECT COALESCE(d.channel,'unknown') channel,count(DISTINCT user_id) users,
 count(DISTINCT user_id) FILTER(WHERE dragged) dragged FROM creations LEFT JOIN distribution d USING(device_id) GROUP BY 1
), facts AS (
 SELECT id,created_at AS at,'registration' kind,EXISTS(SELECT FROM creations WHERE user_id=r.id) converted,NULL::text AS device_id FROM registrations r
 UNION ALL SELECT user_id,created_at,'creation',dragged,device_id FROM creations
 UNION ALL SELECT NULL,calendar_date AT TIME ZONE 'Asia/Shanghai','day',false,NULL FROM bounds b
 CROSS JOIN LATERAL generate_series(date_trunc('day',b.start AT TIME ZONE 'Asia/Shanghai'),
  (b.finish-interval '1 microsecond') AT TIME ZONE 'Asia/Shanghai',interval '1 day') AS dates(calendar_date)
 OPS_ACTIVITY
), counts AS (
 SELECT (at AT TIME ZONE 'Asia/Shanghai')::date AS day,
 count(DISTINCT id) FILTER (WHERE kind='registration') registered,
 count(DISTINCT id) FILTER (WHERE kind='registration' AND converted) registered_creators,
 count(DISTINCT id) FILTER (WHERE kind='creation') creators,
 count(DISTINCT id) FILTER (WHERE kind='creation' AND converted) dragged,
 count(DISTINCT id) FILTER (WHERE kind='active') active,
 count(DISTINCT id) FILTER (WHERE kind='interaction') interacting
 FROM facts GROUP BY GROUPING SETS ((1),())
), results AS (
 SELECT day,jsonb_build_object('registrations',registered,'registeredCreators',registered_creators,
  'newUsers',creators,'withDrag',dragged,'withoutDrag',creators-dragged)
  || CASE WHEN OPS_INCLUDE_ACTIVITY THEN jsonb_build_object('activeUsers',active,'interactingUsers',interacting)
     ELSE '{}'::jsonb END AS metrics FROM counts
) OPS_DETAIL_CTES
SELECT jsonb_build_object('range',jsonb_build_object('from',b.start,'to',b.finish),'timezone','Asia/Shanghai',
 'totals',(SELECT metrics FROM results WHERE day IS NULL),
 'daily',(SELECT jsonb_agg(metrics || jsonb_build_object('date',day) ORDER BY day) FROM results WHERE day IS NOT NULL),
 'channels',COALESCE((SELECT jsonb_object_agg(channel,jsonb_build_object('newUsers',users,
   'withDrag',dragged,'withoutDrag',users-dragged)) FROM channels),'{}'::jsonb)) OPS_DETAIL_JSON FROM bounds b
"""
activity = """
 UNION ALL SELECT COALESCE(u.merged_into_user_id,u.id),e.received_at,
 CASE WHEN e.event_type IN ('desktop_pet.drag_released','food_bowl.filled') THEN 'interaction' ELSE 'active' END,false,e.device_id
 FROM public.petwins_app_analytics_events e CROSS JOIN bounds b
 LEFT JOIN public.petwins_app_devices d ON e.user_id IS NULL AND d.device_id=e.device_id
 JOIN public.petwins_users u ON u.id=COALESCE(e.user_id,d.user_id)
 LEFT JOIN public.petwins_analytics_user_flags f ON f.user_id=u.id
 WHERE e.received_at>=b.start AND e.received_at<b.finish AND NOT COALESCE(f.is_test,false)
 AND e.event_type IN ('app.process_started','app.opened','app.reopened','app.process_heartbeat',
   'desktop_pet.drag_released','food_bowl.filled')
"""

# The optional group card uses the same snapshot and population as the totals.
detail_ctes = """, people AS (
 SELECT id,bool_or(kind='registration') registration,bool_or(kind='creation') creator,
        bool_or(kind='creation' AND converted) dragged FROM facts WHERE id IS NOT NULL GROUP BY id
), links AS (
 SELECT id,device_id FROM facts WHERE id IS NOT NULL AND NULLIF(device_id,'') IS NOT NULL
 UNION SELECT p.id,d.device_id FROM people p JOIN public.petwins_app_devices d ON d.user_id=p.id
 CROSS JOIN bounds b WHERE d.first_seen_at<b.finish AND d.last_seen_at>=b.start AND NULLIF(d.device_id,'') IS NOT NULL
 AND (d.first_seen_at>=b.start OR d.last_seen_at<b.finish OR EXISTS (
   SELECT 1 FROM public.petwins_app_analytics_events e WHERE e.device_id=d.device_id
   AND e.received_at>=b.start AND e.received_at<b.finish))
), devices AS (SELECT DISTINCT device_id FROM links)
"""
detail_json = """
 || jsonb_build_object('details',jsonb_build_object(
 'accounts',COALESCE((SELECT jsonb_agg(jsonb_build_object(
   'id',p.id,'name',u.display_name,'phone',u.phone,'email',u.email,'provider',u.primary_provider,
   'registered',u.created_at,'registration',p.registration,'creator',p.creator,'dragged',p.dragged)
   ORDER BY u.created_at,p.id) FROM people p JOIN public.petwins_users u ON u.id=p.id),'[]'::jsonb),
 'sessions',COALESCE((SELECT jsonb_agg(jsonb_build_object(
   'id',s.user_id,'session',s.session_id,'device',s.device_id,'petId',s.local_pet_id,
   'pet',s.pet_name,'created',s.created_at,'status',s.status,'species',s.species,'breed',s.breed,
   'drags',x.drags,'lastDrag',x.last_drag,'feeds',x.feeds) ORDER BY s.created_at,s.session_id,s.user_id)
   FROM sessions s LEFT JOIN LATERAL (
     SELECT count(DISTINCT COALESCE(NULLIF(e.event_id,''),e.id::text)) FILTER(WHERE e.event_type='desktop_pet.drag_released') drags,
       max(e.received_at) FILTER(WHERE e.event_type='desktop_pet.drag_released') last_drag,
       count(DISTINCT COALESCE(NULLIF(e.event_id,''),e.id::text)) FILTER(WHERE e.event_type='food_bowl.filled') feeds
     FROM public.petwins_app_analytics_events e WHERE e.device_id=s.device_id
       AND e.received_at>s.created_at AND e.received_at<b.finish
       AND e.event_type IN ('desktop_pet.drag_released','food_bowl.filled')) x ON true),'[]'::jsonb),
 'devices',COALESCE((SELECT jsonb_agg(jsonb_build_object(
   'id',l.id,'device',l.device_id,'platform',os.platform,'os',os.version,'app',app.version,'channel',channel.distribution,
   'active',x.active,'drags',x.drags,'feeds',x.feeds,'lastActive',x.last_active,'lastDrag',x.last_drag,'lastFeed',x.last_feed)
   ORDER BY l.id,l.device_id)
   FROM devices d JOIN links l USING(device_id)
""" + identity_joins + """
   LEFT JOIN LATERAL (
     SELECT count(DISTINCT k) FILTER(WHERE event_type='desktop_pet.drag_released') drags,
       count(DISTINCT k) FILTER(WHERE event_type='food_bowl.filled') feeds,
       count(DISTINCT k) FILTER(WHERE event_type LIKE 'app.%') active,
       max(received_at) FILTER(WHERE event_type LIKE 'app.%') last_active,
       max(received_at) FILTER(WHERE event_type='desktop_pet.drag_released') last_drag,
       max(received_at) FILTER(WHERE event_type='food_bowl.filled') last_feed
     FROM (SELECT e.event_type,e.received_at,COALESCE(NULLIF(e.event_id,''),e.id::text) k
       FROM public.petwins_app_analytics_events e WHERE e.device_id=d.device_id
       AND e.received_at>=b.start AND e.received_at<b.finish AND e.event_type IN ('app.process_started',
         'app.opened','app.reopened','app.process_heartbeat','desktop_pet.drag_released','food_bowl.filled')) a
   ) x ON true),'[]'::jsonb)))
"""

if request['mode'] in ('stats', 'report'):
    def timestamp(value, default):
        if not value:
            return default
        assert re.fullmatch(r'\d{4}-\d{2}-\d{2}T[0-9:.]+Z', value)
        return "'" + value + "'::timestamptz"
    start = timestamp(request.get('from'), "date_trunc('day',current_timestamp AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai'")
    end = 'LEAST(current_timestamp,' + timestamp(request.get('to'), 'current_timestamp') + ')'
    query = report
    if request['mode'] == 'stats':
        include = request.get('includeActivity') is True
        query = stats.replace('OPS_ACTIVITY', activity if include else '').replace('OPS_INCLUDE_ACTIVITY', str(include))
        details = request.get('details') is True
        query = query.replace('OPS_DETAIL_CTES', detail_ctes if details else '').replace('OPS_DETAIL_JSON', detail_json if details else '')
    sql = query.replace('OPS_START', start).replace('OPS_END', end)
else:
    assert request['mode'] == 'sql'
    value = request['sql']
    assert isinstance(value, str) and 0 < len(value) <= 20000
    limit = request['limit']
    assert type(limit) is int and 1 <= limit <= 1000
    sql = "SELECT COALESCE(jsonb_agg(to_jsonb(q)),'[]'::jsonb) FROM (SELECT * FROM (\n" + value + '\n) original_query LIMIT ' + str(limit + 1) + ') q'

result = subprocess.run(
    ['docker', 'exec', '-i', postgres['Id'], 'psql', '-h', '/var/run/postgresql', '-XAtq', '--no-password',
     '-v', 'ON_ERROR_STOP=1', '-U', reader, '-d', dsn.path[1:], '-c', guard + sql + '; ROLLBACK;'],
    capture_output=True, timeout=32)
if result.returncode:
    error = next((line.strip() for line in result.stderr.decode(errors='replace').splitlines() if 'ERROR:' in line), 'readonly_query_failed')
    print(json.dumps({'error': error[:500], 'complete': False}))
else:
    value = json.loads(result.stdout)
    if request['mode'] == 'sql':
        value = {'rows': value[:limit], 'returned': min(len(value), limit), 'complete': len(value) <= limit,
                 'limit': limit, 'identity': reader, 'readOnly': True}
    print(json.dumps(value))
