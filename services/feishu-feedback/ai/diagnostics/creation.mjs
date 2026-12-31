// Classify at the read boundary. No paths, error payloads, accounts or request IDs leave SQL.
export const reasonNames = {
  body: "HTTP 响应体读取失败",
  network: "网络请求超时",
  disk: "运行资源空间不足",
  grantTTL: "CDN 授权有效期无效",
  path: "路径不存在",
  nonempty: "目录非空",
  db: "数据库锁冲突",
  io: "磁盘读写错误",
  memory: "内存不足",
  login: "未登录",
  account: "当前登录会话缺失或账号不匹配",
  unauthorized: "模型配置返回 401",
  window: "窗口句柄不可用",
  bridge: "桌面通信超时",
  scale: "窗口缩放读取失败",
  prewarm: "预热窗口冲突",
  ack: "等待桌面应答超时",
  reward: "奖励阶段超时",
  cloud: "云请求失败，缺下游原因",
  native: "原生准备失败",
  other: "缺少具体错误",
};
const classifications = [
  ["body", "[body_read]"],
  ["network", "[timeout]"],
  ["network", "cloud runtime timeout"],
  ["disk", "insufficient storage for runtime content"],
  ["grantTTL", "invalid CDN grant lifetime"],
  ["path", "(os error 3)"],
  ["nonempty", "(os error 145)"],
  ["db", "database is locked"],
  ["io", "disk I/O error"],
  ["memory", "out of memory"],
  ["login", "requires login"],
  ["account", "account_library_account_changed"],
  ["unauthorized", "model configuration unavailable: HTTP 401"],
  ["window", "Windows desktop HWND"],
  ["bridge", "sidecar bridge response"],
  ["scale", "window scale factor"],
  ["prewarm", "staged prewarm"],
  ["cloud", "cloud runtime request failed"],
];
export const classifySQL = `CASE ${classifications.map(([name, part]) => "WHEN strpos(lower(e.error_message),lower('" + part + "'))>0 THEN '" + name + "'").join("\n")}
 WHEN e.error_code='completion_runtime_timeout' AND e.metadata_json#>>'{runtimePreparation,phase}'='await_ack' THEN 'ack'
 WHEN e.error_code='completion_rewards_timeout' THEN 'reward'
 WHEN e.error_code='runtime_prepare_failed' THEN 'native'
 ELSE 'other' END`;

// Native wraps the renderer failure under a nested request. Reject conflicting matches.
export const rendererSQL = (
  bounded = false,
) => `SELECT CASE WHEN count(distinct reason)=1 THEN min(reason) END AS upstream
 FROM (SELECT ${classifySQL} as reason FROM public.petwins_creation_events e
 WHERE e.session_id=f.session_id AND e.device_id=f.device_id AND e.user_id=f.user_id
 AND nullif(e.device_id,'') IS NOT NULL AND f.error_code='runtime_prepare_failed' AND f.metadata_json#>>'{runtimePreparation,native,failed}'='true'
 AND e.error_code='renderer_startup_failed' AND e.status='failed'
 AND nullif(e.metadata_json->>'requestId','')=f.metadata_json#>>'{runtimePreparation,requestId}'
 AND abs(extract(epoch from (e.created_at-f.created_at)))<=180 ${bounded ? "AND e.created_at>=(SELECT lo FROM bounds) AND e.created_at<(SELECT hi FROM bounds)" : ""}) matching`;

export function creationQuery(start, end) {
  if (![start, end].every((n) => Number.isSafeInteger(n) && n > 0) || end <= start || end - start > 31 * 86400000)
    throw Error("invalid window");
  return `WITH bounds AS (SELECT to_timestamp(${start}/1000.0) lo,least(now(),to_timestamp(${end}/1000.0)) hi),
 sessions AS (SELECT s.*,lo,hi FROM public.petwins_creation_sessions s CROSS JOIN bounds
 LEFT JOIN public.petwins_analytics_user_flags u ON u.user_id=s.user_id
 WHERE NOT coalesce(u.is_test,false) AND s.session_id NOT LIKE 'pet-sync:%'
 AND s.created_at<hi AND (s.created_at>=lo OR EXISTS(SELECT 1 FROM public.petwins_creation_events x WHERE x.session_id=s.session_id AND x.created_at>=lo AND x.created_at<hi))),
 events AS (SELECT e.*, ${classifySQL} AS reason FROM public.petwins_creation_events e JOIN sessions s USING(session_id)
 WHERE e.created_at>=s.lo AND e.created_at<s.hi),
 captures AS MATERIALIZED (
 SELECT a.user_id,a.device_id,a.app_session_id,a.app_version,a.received_at,
 a.properties_json#>'{session,telemetryIntegrity}' integrity,c->'causal' op,
 c->>'observationSequence' observed,c->>'atMs' stamp,
 EXISTS(SELECT 1 FROM jsonb_array_elements(a.properties_json#>'{session,recentFaults}') z
 WHERE z#>>'{integrity,failed}' IS NOT NULL AND z#>>'{integrity,failed}' <> '0') lost
 FROM public.petwins_app_analytics_events a CROSS JOIN bounds
 CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(a.properties_json#>'{session,recentFaults}')='array'
 THEN a.properties_json#>'{session,recentFaults}' ELSE '[]'::jsonb END) c
 WHERE a.received_at>=lo AND a.received_at<hi AND a.event_type IN ('app.process_heartbeat','app.process_ended')
 AND a.properties_json#>>'{session,identity,sessionId}'=a.app_session_id
 AND a.properties_json#>>'{session,identity,appVersion}'=a.app_version
 AND c->>'operation'='operation:observed' AND c#>>'{causal,contextRef}' IS NOT NULL
 AND EXISTS(SELECT 1 FROM events ev WHERE ev.status='failed' AND ev.metadata_json->>'diagnosticId'=a.app_session_id
 AND ev.user_id=a.user_id AND ev.device_id=a.device_id)),
 failures AS (SELECT f.session_id,f.created_at,f.error_code,f.reason,r.upstream,f.device_id,f.user_id FROM events f LEFT JOIN LATERAL
 (${rendererSQL(true)}) r ON true WHERE f.status='failed')
 SELECT row_number() over(order by s.created_at,s.session_id) AS seq,
 CASE WHEN s.user_id IS NOT NULL THEN dense_rank() over(order by s.user_id) END AS subject,
 to_char(s.hi AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD HH24:MI:SS') AS cutoff,
 to_char(s.created_at AT TIME ZONE 'Asia/Shanghai','MM-DD HH24:MI') AS started,
 s.status,s.phase,s.created_at<s.lo AS prior,
 s.image_total AS expected_views,s.image_completed AS reported_views,s.image_running AS running_views,
 (SELECT count(distinct t.view_key) FROM public.petwins_creation_image_tasks t
 WHERE t.session_id=s.session_id AND t.status IN ('succeeded','completed') AND t.completed_at<s.hi) AS successful_views,
 CASE WHEN EXISTS(SELECT 1 FROM events x WHERE x.session_id=s.session_id AND x.metadata_json->>'skippedForAccountSync'='true')
 AND NOT EXISTS(SELECT 1 FROM public.petwins_creation_workflow_runs w WHERE w.session_id=s.session_id) THEN 'sync'
 WHEN EXISTS(SELECT 1 FROM public.petwins_web_creation_origins o WHERE o.session_id=s.session_id) THEN 'web'
 WHEN s.session_id LIKE 'onboarding:%' THEN 'desktop'
 WHEN EXISTS(SELECT 1 FROM public.petwins_creation_workflow_runs w WHERE w.session_id=s.session_id) THEN 'workflow'
 ELSE 'entry' END AS channel,
 EXISTS(SELECT 1 FROM public.petwins_creation_workflow_runs w JOIN public.petwins_creation_workflow_checkpoints c
 ON c.run_id=w.run_id AND c.run_revision=w.revision WHERE w.session_id=s.session_id AND c.node_id='publish' AND c.outcome='succeeded' AND c.committed_at<s.hi) AS published,
 EXISTS(SELECT 1 FROM public.petwins_pets p WHERE p.creation_authority_key='session:'||s.session_id AND p.creator_user_id=s.user_id AND p.created_at<s.hi) AS registered,
 (SELECT count(*) FROM public.petwins_creation_image_attempts a WHERE a.session_id=s.session_id AND a.settled_at<s.hi AND a.outcome='succeeded') AS images,
 (SELECT count(*) FROM public.petwins_creation_image_attempts a WHERE a.session_id=s.session_id AND a.started_at<s.hi) AS attempts,
 (SELECT count(distinct nullif(e.metadata_json#>>'{runtimePreparation,requestId}','')) FROM events e WHERE e.session_id=s.session_id AND e.error_code='runtime_prepare_failed') AS failed_requests,
 (SELECT count(*) FROM events e WHERE e.session_id=s.session_id AND e.error_code='completion_runtime_timeout'
 AND nullif(e.metadata_json#>>'{runtimePreparation,requestId}','') IS NOT NULL AND NOT EXISTS(SELECT 1 FROM events p
 WHERE p.session_id=e.session_id AND p.user_id=e.user_id AND p.device_id=e.device_id
 AND p.event_type='creation_desktop_preparation_observed' AND p.metadata_json->>'requestId'=e.metadata_json#>>'{runtimePreparation,requestId}')) AS no_receipt,
 last_ready IS NOT NULL AS ready,ev.other_ready,ev.devices,fail.foreign_failures=0 AND last_ready>last_failure AS after_failure,ev.native_done,ev.local_done,ev.acknowledged,
 EXISTS(SELECT 1 FROM public.petwins_app_analytics_events a WHERE a.device_id=s.device_id AND a.user_id=s.user_id
 AND a.event_type='desktop_pet.drag_released' AND a.received_at>coalesce(last_failure,s.created_at) AND a.received_at<s.hi
 AND a.occurred_at_ms>extract(epoch FROM coalesce(last_failure,s.created_at))*1000 AND a.occurred_at_ms<extract(epoch FROM s.hi)*1000) AS later_drag,
 (SELECT coalesce(json_agg(distinct e.metadata_json#>>'{clientContext,appVersion}'),'[]'::json)
 FROM events e WHERE e.session_id=s.session_id AND e.status='failed' AND e.metadata_json#>>'{clientContext,appVersion}' SIMILAR TO '[0-9]+[.][0-9]+[.][0-9]+') versions,
 (SELECT coalesce(json_agg(distinct e.metadata_json#>>'{clientContext,platform}'),'[]'::json)
 FROM events e WHERE e.session_id=s.session_id AND e.status='failed' AND e.metadata_json#>>'{clientContext,platform}' IN ('windows','macos')) platforms,
 (SELECT coalesce(json_agg(json_build_object(
 'attempt',a.ordinal,'version',CASE WHEN a.version SIMILAR TO '[0-9]+[.][0-9]+[.][0-9]+' THEN a.version END,
 'observations',(SELECT json_agg(obs) FROM (
 SELECT DISTINCT jsonb_build_object('trace',op->>'traceId','span',op->>'spanId','parent',op->>'parentSpanId',
 'action',op->>'name','phase',op->>'phase','outcome',op->>'outcome','seq',op->>'sequence','stamp',stamp,'observed',observed,
 'last',integrity->>'lastSequence','lost',lost OR (integrity->>'droppedCommands') IS DISTINCT FROM '0') obs
 FROM captures o WHERE o.user_id=a.user_id AND o.device_id=a.device_id AND o.app_version=a.version
 AND o.app_session_id=a.metadata_json->>'diagnosticId'
 AND o.received_at BETWEEN a.created_at-interval '5 minutes' AND a.created_at+interval '10 minutes'
 AND op->>'contextRef'=encode(sha256(convert_to(coalesce(nullif(a.prep->>'requestId',''),nullif(a.metadata_json->>'requestId','')),'UTF8')),'hex')
 LIMIT 65) matched),
 'checkpoint',CASE WHEN a.step='runtime' AND nullif(a.prep->>'requestId','') IS NOT NULL AND a.prep->>'phase' IN ('await_ack','stage_box','begin','prepare_desktop') THEN
 json_build_object('phase',a.prep->>'phase','timeout',a.error_code='completion_runtime_timeout',
 'nativePrepared',CASE WHEN a.prep->>'nativePrepared' IN ('true','false') THEN (a.prep->>'nativePrepared')::boolean END,
 'desktopPrepared',CASE WHEN a.prep->>'desktopPrepared' IN ('true','false') THEN (a.prep->>'desktopPrepared')::boolean END,
 'boxPrepared',CASE WHEN a.prep->>'boxPrepared' IN ('true','false') THEN (a.prep->>'boxPrepared')::boolean END,
 'runtimeCaptured',CASE WHEN a.prep->>'runtimeCaptured' IN ('true','false') THEN (a.prep->>'runtimeCaptured')::boolean END,
 'failed',CASE WHEN a.prep#>>'{native,failed}' IN ('true','false') THEN (a.prep#>>'{native,failed}')::boolean END,
 'progressReady',CASE WHEN a.prep#>>'{native,progressReady}' IN ('true','false') THEN (a.prep#>>'{native,progressReady}')::boolean END) END,
 'reason',a.reason,'account',a.user_id=s.user_id AND nullif(a.device_id,'') IS NOT NULL,
 'source',CASE WHEN a.error_code='renderer_startup_failed' AND a.step='runtime_resources' THEN 'renderer'
 WHEN a.error_code='creation_start_failed' AND a.step IN ('floating-fallback','questionnaire-entry') THEN 'start' ELSE 'other' END,
 'exact',a.error_message IN ('insufficient storage for runtime content','invalid CDN grant lifetime','cloud model configuration unavailable: HTTP 401')
 ) order by a.created_at,a.id),'[]'::json) FROM (
 SELECT e.*,e.metadata_json->'runtimePreparation' AS prep,e.metadata_json#>>'{clientContext,appVersion}' AS version,
 dense_rank() over(order by e.device_id,coalesce(nullif(e.metadata_json#>>'{runtimePreparation,requestId}',''),nullif(e.metadata_json->>'requestId',''),e.id::text)) ordinal
 FROM events e WHERE e.session_id=s.session_id AND e.status='failed' ORDER BY e.created_at,e.id LIMIT 512) a) AS facts,
 fail.total>512 AS truncated,
 fail.errors,fail.linked,fail.unlinked,fail.total
 FROM sessions s
 CROSS JOIN LATERAL (SELECT max(created_at) FILTER(WHERE metadata_json#>>'{runtimePreparation,phase}'='ready' AND event_type='creation_completion_runtime_observed' AND device_id=s.device_id AND user_id=s.user_id) last_ready,
 count(distinct device_id) FILTER(WHERE status='failed' OR event_type='creation_completion_runtime_observed') AS devices,
 bool_or(metadata_json#>>'{runtimePreparation,phase}'='ready' AND event_type='creation_completion_runtime_observed' AND device_id<>s.device_id AND user_id=s.user_id) AS other_ready,
 bool_or(event_type='creation_native_job_completed') native_done,bool_or(event_type='creation_local_pet_created') local_done,
 bool_or(metadata_json->>'stage'='ack_issued') acknowledged FROM events WHERE session_id=s.session_id) ev
 CROSS JOIN LATERAL (SELECT max(latest) last_failure,coalesce(sum(n),0) total,coalesce(sum(foreign_errors),0) foreign_failures,coalesce(sum(matches),0) linked,coalesce(sum(missing),0) unlinked,
 coalesce(json_agg(json_build_array(reason,n) order by n desc,reason),'[]'::json) errors
 FROM (SELECT reason,count(*) n,max(created_at) latest,count(upstream) matches,count(*) filter(where device_id is distinct from s.device_id or user_id is distinct from s.user_id) foreign_errors,
 count(*)filter(where error_code='runtime_prepare_failed' and upstream is null) missing
 FROM failures WHERE session_id=s.session_id GROUP BY 1) grouped) fail
 ORDER BY seq`;
}

export function summarizeCreation(row) {
  const { channel, status, published, ready, after_failure, errors } = row;
  if (channel === "sync" || channel === "entry") return { ...row, outcome: channel };
  if (!published) return { ...row, outcome: "no-publication" };
  const stale =
    row.expected_views > 0 &&
    row.successful_views === row.expected_views &&
    (row.reported_views < row.expected_views || row.running_views > 0);
  if (status !== "completed" || stale) return { ...row, outcome: "status-conflict" };
  if (channel !== "desktop") return { ...row, outcome: "published" };
  if (!ready) return { ...row, outcome: "missing-ready" };
  if (!errors.length) return { ...row, outcome: "ready" };
  return { ...row, outcome: after_failure ? "ready-after-error" : "later-failure" };
}
