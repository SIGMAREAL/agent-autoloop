// Never return raw identities or arbitrary event properties to the model.
import { diagnostics } from "./bug-diagnostic.mjs";
import { readFileSync } from "node:fs";
import { queryProductionData } from "./production-data.mjs";
import { queryEvents } from "../../maozai-ops/onboarding.mjs";
export const scopes = [
  "startup",
  "onboarding",
  "creation",
  "travel",
  "feeding",
  "interaction",
  "performance",
  "operation",
];
const empty = { state: "unknown" };
function databaseProbe({ scope, at, platform, appVersion, petName }) {
  const clock = "to_timestamp(" + at + "/1000.0)";
  const when = clock + "+interval '2 minutes'";
  if (scope === "travel")
    return `
 SELECT t.return_at_client_ms as due,
 floor(extract(epoch from j.created_at)*1000) as requested,
 floor(extract(epoch from j.completed_at)*1000) as archived,
 floor(extract(epoch from t.completed_at)*1000) as returned,
 j.status as job, (count(*) over (partition by t.user_id)) as per_user,
 ${petName ? "p.name='" + petName + "'" : "false"} as named
 FROM public.petwins_travel_sessions t
 LEFT JOIN public.petwins_pets p ON p.id::text=t.pet_id::text AND p.owner_user_id=t.user_id
 LEFT JOIN public.petwins_travel_postcard_jobs j ON j.user_id=t.user_id AND j.local_travel_id=t.local_travel_id AND j.device_id=t.device_id
 WHERE t.return_at_client_ms BETWEEN ${at}-172800000 AND ${at}
 AND t.created_at<=${when} ORDER BY t.return_at_client_ms DESC LIMIT 101`;
  if (scope === "creation" || scope === "onboarding")
    return `
 SELECT e.error_code as reason,e.event_type as stage,count(*) as failures,count(distinct e.session_id) as sessions
 FROM public.petwins_creation_events e
 WHERE e.created_at BETWEEN ${clock}-interval '24 hours' AND ${when}
 AND e.status='failed' GROUP BY e.error_code,e.event_type ORDER BY failures DESC LIMIT 20`;
  if (!["startup", "feeding", "performance"].includes(scope)) return;
  const filter =
    (platform ? " AND platform='" + platform + "'" : "") + (appVersion ? " AND app_version='" + appVersion + "'" : "");
  return `SELECT platform,app_version AS version,
 count(*) filter(where event_type='app.process_started') as starts,
 count(*) filter(where event_type='app.process_ended') as ends,
 count(*) filter(where event_type='app.quit_requested') as quits,
 count(*) filter(where event_type='food_bowl.filled') as fills,
 floor(extract(epoch from ${clock}-max(received_at))/60) AS minutes
 FROM public.petwins_app_analytics_events WHERE received_at BETWEEN ${clock}-interval '90 minutes' AND ${when}
 AND event_type IN ('app.process_started','app.process_ended','app.quit_requested','food_bowl.filled')
 AND coalesce(properties_json->>'distribution','') NOT IN ('dev','internal','qa') ${filter}
 GROUP BY device_id,platform,app_version LIMIT 101`;
}
const label = (v) => (typeof v === "string" && /^[a-zA-Z0-9_.-]{1,60}$/.test(v) ? v : "");
function summarize(input, rows) {
  const { at, scope, appVersion, platform } = input;
  if (scope === "travel") {
    const late = rows.filter(
      (r) => r.requested > 0 && r.requested <= at && at - r.due > 600000 && (!r.archived || r.archived > at),
    );
    const backfill = late.filter((r) => r.archived > at && r.archived <= at + 86400000);
    const named = late.filter((r) => r.named);
    const users = late.filter((r) => Number(r.per_user) === 1).length;
    const span =
      backfill.length > 1
        ? Math.round(
            (Math.max(...backfill.map((r) => +r.archived)) - Math.min(...backfill.map((r) => +r.archived))) / 1000,
          )
        : null;
    return {
      state: named.length === 1 ? "candidate" : late.length ? "cohort" : "unknown",
      affected: users,
      detail:
        `48 小时内到期 ${rows.length} 笔，反馈时已逾期十分钟仍未归档 ${late.length} 笔，至少 ${users} 个账号，随后一天归档 ${backfill.length} 笔` +
        (span !== null ? "，归档跨度 " + span + " 秒" : "") +
        (input.petName ? "，同名逾期 " + named.length + " 笔" : ""),
    };
  }
  if (scope === "onboarding" || scope === "creation") {
    return {
      state: rows.length ? "cohort" : "unknown",
      detail:
        "24 小时创建失败分组（不能归给本人） " +
        rows
          .slice(0, 4)
          .map((r) => [label(r.stage), label(r.reason), Number(r.sessions) + " 次会话"].join(" "))
          .join("、"),
    };
  }
  if (scope === "feeding") {
    const nearby = rows.filter((r) => r.fills > 0 && r.minutes <= 30);
    return {
      state: nearby.length ? "context" : "unknown",
      detail: "30 分钟内有加粮记录的设备组 " + nearby.length + "，加粮不能证明进食完成或气泡状态",
    };
  }
  const bursts = rows.filter((r) => r.starts >= 2 && r.starts - Math.max(r.ends, r.quits || 0) >= 2 && r.minutes <= 60);
  if (
    scope === "startup" &&
    bursts.length === 1 &&
    appVersion &&
    platform &&
    bursts[0].version === appVersion &&
    bursts[0].platform === platform
  ) {
    const b = bursts[0];
    return {
      state: "candidate",
      version: appVersion,
      detail: `同版本同平台仅一组密集重启，90 分钟内启动 ${b.starts} 次、结束 ${b.ends} 次，最近相隔 ${b.minutes} 分钟。缺结束事件不证明崩溃`,
    };
  }
  return {
    state: bursts.length ? "cohort" : "unknown",
    detail: "近 90 分钟密集重启设备组 " + bursts.length + "，无崩溃栈或帧耗时",
  };
}

async function actions({ at, scope, action, appVersion, platform }, file) {
  const onboarding = ["creation", "onboarding"].includes(scope);
  if (!file || (!action && !onboarding)) return;
  const match = onboarding
    ? "event IN ('onboarding_error','onboarding_abandoned','onboarding_resumed','onboarding_transition')"
    : "event IN ('ordinary.action_failed','ordinary.action_completed') AND properties.action_name='" + action + "'";
  const sql = `SELECT properties.app_version,properties.platform,
 if(event='onboarding_transition',toString(properties.to_state),event),
 properties.error_code,count(),uniqExact(person_id),max(toUnixTimestamp64Milli(timestamp))
 FROM events WHERE timestamp>=fromUnixTimestamp64Milli(${at - 86400000}) AND timestamp<=fromUnixTimestamp64Milli(${at + 120000})
 AND properties.environment='prod' AND coalesce(toString(properties.is_test_user),'false')!='true'
 AND ${match} ${appVersion ? "AND properties.app_version='" + appVersion + "'" : ""} ${platform ? "AND properties.platform='" + platform + "'" : ""}
 GROUP BY 1,2,3,4 ORDER BY 7 DESC LIMIT 40`;
  const key = readFileSync(file, "utf8").trim();
  const { results } = await queryEvents(key, sql);
  const failures = results.filter((r) => r[2] === "ordinary.action_failed" || r[2] === "onboarding_error");
  const isolated =
    appVersion &&
    failures.length === 1 &&
    Number(failures[0][5]) === 1 &&
    at - failures[0][6] < 3600000 &&
    results.length < 40;
  return {
    state: isolated ? "candidate" : results.length ? "cohort" : "unknown",
    detail:
      (action || "引导") +
      " 24 小时内 " +
      (results.length ? "" : "无匹配操作") +
      [...failures, ...results.filter((r) => !failures.includes(r))]
        .slice(0, 5)
        .map(([v, p, step, err, n, people, ms]) =>
          [
            label(v),
            label(p),
            label(step),
            label(err),
            Number(n) + "次",
            Number(people) + "人",
            Math.round((at - ms) / 60000) + "分钟前",
          ]
            .filter(Boolean)
            .join(" "),
        )
        .join("、"),
  };
}
export async function signals(input, { reader, onboardingKeyFile }, query = queryProductionData) {
  const { at, scope, appVersion, platform, action, petName } = input;
  if (
    !Number.isSafeInteger(at) ||
    at <= 0 ||
    at > Date.now() + 60000 ||
    !scopes.includes(scope) ||
    (appVersion && !/^\d+\.\d+\.\d+$/.test(appVersion)) ||
    (platform && !["windows", "macos", "ios"].includes(platform)) ||
    (action && !/^[a-z][a-z0-9_.]{2,60}$/.test(action)) ||
    (petName && !/^[\p{L}\p{N}_ -]{1,32}$/u.test(petName))
  )
    return empty;
  const sql = databaseProbe(input);
  const trail = onboardingKeyFile
    ? async (sid, anchor) => {
        const { results } = await queryEvents(
          readFileSync(onboardingKeyFile, "utf8").trim(),
          `SELECT properties.diagnostic_id,toUnixTimestamp64Milli(timestamp),properties.action_name,properties.diagnostic_trail
        FROM events WHERE properties.diagnostic_id='${sid}' AND properties.session_id='${sid}'
        AND event IN ('ordinary.action_failed','onboarding_error') AND properties.environment='prod'
        AND coalesce(toString(properties.is_test_user),'false')!='true'
        AND timestamp BETWEEN fromUnixTimestamp64Milli(${anchor - 315000}) AND fromUnixTimestamp64Milli(${anchor})
        ORDER BY timestamp DESC LIMIT 51`,
        );
        return results.length >= 51 ? [] : results;
      }
    : undefined;
  const [db, ph, diagnostic] = await Promise.all([
    sql && reader
      ? query(reader, { sql, limit: 101 })
          .then(({ rows, complete }) =>
            !rows || complete === false || rows.length >= 101
              ? { state: "unavailable", detail: "未取得完整结果" }
              : summarize(input, rows),
          )
          .catch(() => ({ state: "unavailable" }))
      : null,
    actions(input, onboardingKeyFile).catch(() => ({ state: "unavailable" })),
    reader
      ? diagnostics(input, (sql) => query(reader, { sql, limit: 101 }), trail).catch(() => ({ state: "unavailable" }))
      : null,
  ]);
  const sources = [
    diagnostic && { source: "诊断现场", ...diagnostic },
    db && { source: "业务库", ...db },
    ph && { source: "PostHog", ...ph },
  ].filter(Boolean);
  const state =
    ["linked", "candidate", "cohort", "context", "unavailable"].find((s) => sources.some((x) => x.state === s)) ||
    "unknown";
  return { state, sources };
}
