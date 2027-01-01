// Only the host binds identifiers and chooses statements. Model output can select a named observation.
import { readFileSync } from "node:fs";
import { invokeJob } from "../../../platforms/core/rbac.mjs";
import { queryEvents } from "../../maozai-ops/onboarding.mjs";
import { queryProductionData } from "./production-data.mjs";
export const sources = ["handoff", "process", "journey"];
const key = (x) => typeof x === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(x);
const validSession = (x) => typeof x === "string" && /^[-A-Za-z0-9_.:]{1,220}$/.test(x);
const time = (x) => Number.isSafeInteger(x) && x > 0;
export async function runtimeEvidence({ creation, owner, failure, sid }, kind, query) {
  if (!key(owner) || !validSession(creation) || !time(failure) || !["handoff", "process"].includes(kind))
    throw Error("invalid_scope");
  const start = "to_timestamp(" + failure + "/1000.0)";
  const scope = `WITH s AS (SELECT session_id,user_id,device_id FROM public.petwins_creation_sessions
 WHERE session_id='${creation}' AND user_id='${owner}' AND device_id<>'' AND created_at BETWEEN ${start}-interval '1 day' AND ${start}+interval '1 second') `;
  const handoff = ` , trace AS (SELECT e.created_at AS t,e.event_type AS event,e.metadata_json->'runtimePreparation' AS p,
 e.metadata_json->>'stage' AS stage,e.metadata_json->>'reason' AS reason,
 coalesce(e.metadata_json#>>'{runtimePreparation,requestId}',e.metadata_json->>'requestId') AS rid
 FROM s JOIN public.petwins_creation_events e USING(session_id,user_id,device_id)
 WHERE e.created_at BETWEEN ${start}-interval '10 minutes' AND ${start}+interval '5 minutes'
 AND e.event_type IN ('creation_completion_failed','creation_completion_runtime_observed','creation_desktop_preparation_observed'))
 SELECT to_char(t AT TIME ZONE 'Asia/Shanghai','HH24:MI:SS.MS') AS at,
 CASE WHEN rid IS NOT NULL THEN dense_rank() OVER(ORDER BY rid) END AS request,
 event,stage,reason,p->>'phase' AS phase,p->>'elapsedMs' AS elapsed,
 p->>'nativePrepared' AS native,p->>'desktopPrepared' AS desktop,p->>'boxPrepared' AS box,
 p->>'runtimeCaptured' AS captured,p#>>'{native,progress,windowExists}' AS window_exists,
 p#>>'{native,progress,primaryWindowMatches}' AS primary_matches,
 p#>>'{native,progress,handoffEntered}' AS entered,p#>>'{native,hasLease}' AS lease,
 p#>>'{native,hasPresentation}' AS presentation,p#>>'{native,publicLeaseMode}' AS mode,
 p#>>'{native,failed}' AS failed,p#>>'{native,ready}' AS ready,p#>>'{native,errorCode}' AS error
 FROM trace WHERE stage IS NOT NULL OR p IS NOT NULL ORDER BY t LIMIT 101`;
  if (kind === "process" && !key(sid)) throw Error("invalid_scope");
  const processSQL = `SELECT to_char(date_trunc('second',e.received_at) AT TIME ZONE 'Asia/Shanghai','HH24:MI:SS') AS at,
 event_type AS event, properties_json->>'source' AS source,properties_json#>>'{session,stage}' AS stage,
 properties_json#>>'{session,webContentTerminationCount}' AS terminations,
 properties_json->>'droppedObservationCommands' AS dropped, count(*) AS count
 FROM s JOIN public.petwins_app_analytics_events e USING(user_id,device_id)
 WHERE e.received_at BETWEEN ${start}-interval '5 minutes' AND ${start}+interval '2 minutes'
 AND coalesce(e.properties_json#>>'{session,identity,sessionId}',e.app_session_id)='${sid}'
 AND event_type IN ('app.process_heartbeat','app.reopened','app.started','app.exited','app.crashed')
 GROUP BY 1,2,3,4,5,6 ORDER BY 1 LIMIT 101`;
  const { rows, complete } = await query(scope + (kind === "handoff" ? handoff : processSQL));
  if (!complete || rows.length > 100) throw Error("incomplete");
  return rows.map((r) =>
    Object.fromEntries(
      Object.entries(r).filter(
        ([, v]) => typeof v === "number" || (typeof v === "string" && /^[\w.:-]{1,96}$/.test(v)),
      ),
    ),
  );
}
const journeyEvents = [
  "onboarding_error",
  "onboarding_transition",
  "ordinary.action_failed",
  "ordinary.action_cancelled",
  "$exception",
];
export async function journeyEvidence({ owner, sid, failure }, query) {
  if (!key(owner) || !key(sid) || sid.length < 16 || !time(failure)) throw Error("invalid_scope");
  const lo = failure - 300000,
    hi = failure + 120000;
  const { results } = await query(`SELECT toUnixTimestamp64Milli(timestamp),event,properties.environment
 FROM events WHERE distinct_id='${owner}' AND properties.session_id='${sid}' AND properties.$session_id='${sid}'
 AND properties.analytics_source='app' AND properties.environment IN ('prod','dev')
 AND event IN ('${journeyEvents.join("','")}') AND timestamp BETWEEN fromUnixTimestamp64Milli(${lo}) AND fromUnixTimestamp64Milli(${hi}) ORDER BY timestamp LIMIT 101`);
  if (results.length > 100) throw Error("incomplete");
  return results
    .filter(
      ([t, e, env]) =>
        Number.isSafeInteger(+t) && t >= lo && t <= hi && journeyEvents.includes(e) && ["prod", "dev"].includes(env),
    )
    .map(([t, event, env]) => ({ at: new Date(+t + 28800000).toISOString().slice(11, 23), event, env }));
}
export function caseReader(c, issue, identity) {
  const g = c.bugGovernance,
    d = g.diagnostics;
  if (
    !identity ||
    !key(identity.owner) ||
    !validSession(identity.creation) ||
    !c.authority ||
    !g.live ||
    !g.source ||
    g.primary ||
    !d ||
    !time(identity.failure)
  )
    return { available: [] };
  const available = sources.filter((k) =>
    k === "journey"
      ? d.onboardingKeyFile && key(identity.sid) && identity.sid.length >= 16
      : d.reader && (k === "handoff" || key(identity.sid)),
  );
  return {
    available,
    read: (kind) => {
      if (!available.includes(kind)) throw Error("invalid_scope");
      return invokeJob(
        c.authority,
        kind === "journey" ? "posthog.transitions" : "petwins.creation.timeline",
        { repo: c.repo, issue: issue.number, probe: kind },
        () =>
          kind === "journey"
            ? journeyEvidence(identity, (sql) => queryEvents(readFileSync(d.onboardingKeyFile, "utf8").trim(), sql))
            : runtimeEvidence(identity, kind, (sql) => queryProductionData(d.reader, { sql, limit: 101 })),
      );
    },
  };
}
export async function inquire({ available, read, run, now = Date.now }) {
  const start = now(),
    findings = {},
    trace = { rounds: 0, stop: "budget", reads: [] };
  let previous,
    tokens = 0;
  for (let round = 1; round <= 3; round++) {
    const left = available.filter((k) => !Object.hasOwn(findings, k));
    const remaining = 1140000 - (now() - start);
    if (round > 1 && remaining < 90000) break;
    let response;
    try {
      response = await run({ round, previous, findings, remaining, available: left });
    } catch (e) {
      if (!previous || e.code !== "ETIMEDOUT") throw e;
      trace.stop = "interrupted";
      tokens = null;
      break;
    }
    const { answer, tokens: count } = response;
    trace.rounds = round;
    tokens = tokens === null || !Number.isSafeInteger(count) ? null : tokens + count;
    previous = answer;
    const requested = left.filter((k) => answer.queries?.includes(k));
    const solved = answer.ready && answer.root && answer.evidence && answer.test && !answer.gap;
    if (solved && !answer.emergency && !requested.length && !left.length) {
      trace.stop = "resolved";
      break;
    }
    if (answer.emergency) {
      trace.stop = "emergency";
      break;
    }
    // One independent countercheck even with no service data. Never repeat a read just to fill a budget.
    const next = requested.length && round === 1 ? requested : left;
    if ((!next.length && round > 1) || round === 3) {
      trace.stop = trace.reads.some((r) => r.count === null) ? "unavailable" : "exhausted";
      break;
    }
    await Promise.all(
      next.map(async (k) => {
        try {
          findings[k] = await read(k);
        } catch (e) {
          if (e.message === "access_denied" || e.message === "invalid_scope") throw e;
          findings[k] = "unavailable";
        }
      }),
    );
    for (const k of next)
      trace.reads.push({ source: k, count: Array.isArray(findings[k]) ? findings[k].length : null });
  }
  const answer = { ...previous };
  delete answer.queries;
  if (trace.stop !== "resolved") answer.ready = false;
  if (["budget", "interrupted"].includes(trace.stop) && answer.brief) {
    answer.brief = { ...answer.brief, change: "本轮追查没有完成，暂不建议改动。" };
  }
  return { answer, tokens, trace };
}
