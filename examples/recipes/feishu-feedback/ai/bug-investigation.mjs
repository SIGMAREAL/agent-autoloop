import { execFileSync } from "node:child_process";
import { queryProductionData } from "./production-data.mjs";
import { fixes } from "./bug-inbox.mjs";
import { digest } from "./governance.mjs";

const providers = new Map([
  ["wechat", "微信"],
  ["apple", "Apple"],
  ["phone", "手机号"],
  ["email", "邮箱"],
  ["google", "Google"],
]);

// Never query by the Feishu operator. A name is a search key, not proof of identity.
export async function creationEvidence({ petName, at }, reader, query = queryProductionData) {
  const unknown = { state: "unknown" };
  if (
    !reader ||
    !Number.isSafeInteger(at) ||
    at <= 0 ||
    at > Date.now() + 60000 ||
    !/^([\p{L}\p{N}_ -]{1,32})$/u.test(petName || "") ||
    !petName.trim()
  )
    return unknown;
  const sql = `WITH candidates AS (
   SELECT session_id,user_id,device_id,created_at FROM public.petwins_creation_sessions
   WHERE pet_name='${petName}' AND created_at BETWEEN to_timestamp(${at}/1000.0)-interval '14 days' AND to_timestamp(${at}/1000.0)+interval '2 minutes' LIMIT 2
 )
 SELECT s.user_id AS subject,s.session_id AS sid,
   to_char(f.created_at AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD HH24:MI:SS') AS at,
   f.error_code AS failure,f.duration_ms AS duration,f.metadata_json#>>'{runtimePreparation,phase}' AS phase,
   EXISTS(SELECT 1 FROM public.petwins_creation_events WHERE session_id=s.session_id AND event_type='creation_local_pet_created' AND created_at<=f.created_at) AS local,
   (SELECT duration_ms FROM public.petwins_creation_events WHERE session_id=s.session_id AND created_at>f.created_at AND metadata_json#>>'{runtimePreparation,phase}'='ready' ORDER BY created_at LIMIT 1) AS recovered,
   login.provider AS login,to_char(login.result_consumed_at AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD HH24:MI') AS login_at,
   (SELECT string_agg(DISTINCT provider,',' ORDER BY provider) FROM public.petwins_user_identities
       WHERE user_id=s.user_id AND created_at<=s.created_at AND (released_at IS NULL OR released_at>s.created_at)) AS bound,
   stages.received,stages.acknowledged,stages.later_ack,
   a.platform,a.app_version AS ver,a.properties_json#>>'{session,identity,osVersion}' AS os,
   coalesce(a.properties_json->>'distribution',a.properties_json#>>'{session,identity,distribution}') AS channel
 FROM candidates s
 LEFT JOIN LATERAL (SELECT provider,result_consumed_at FROM public.petwins_oauth_login_states
   WHERE device_id=s.device_id AND device_id<>'' AND status='completed' AND completed_at IS NOT NULL
     AND result_consumed_at BETWEEN s.created_at-interval '45 days' AND s.created_at
   ORDER BY result_consumed_at DESC LIMIT 1) login ON true
 LEFT JOIN LATERAL (SELECT * FROM public.petwins_creation_events WHERE session_id=s.session_id AND status='failed' AND nullif(error_code,'') IS NOT NULL
     AND created_at BETWEEN s.created_at AND least(s.created_at+interval '1 day',to_timestamp(${at}/1000.0)+interval '2 minutes') ORDER BY created_at DESC LIMIT 1) f ON true
 LEFT JOIN LATERAL (
   SELECT count(*) FILTER (WHERE created_at<=f.created_at AND metadata_json->>'stage'='prepare_received')>0 AS received,
          count(*) FILTER (WHERE created_at<=f.created_at AND metadata_json->>'stage'='ack_issued')>0 AS acknowledged,
          count(*) FILTER (WHERE created_at>f.created_at AND metadata_json->>'stage'='ack_issued')>0 AS later_ack
   FROM public.petwins_creation_events WHERE session_id=s.session_id AND event_type='creation_desktop_preparation_observed'
     AND created_at >= (SELECT max(created_at) FROM public.petwins_creation_events WHERE session_id=s.session_id
         AND event_type='creation_completion_runtime_started' AND created_at<=f.created_at)
 ) stages ON f.metadata_json#>>'{runtimePreparation,phase}'='await_ack'
 LEFT JOIN LATERAL (SELECT platform,app_version,properties_json FROM public.petwins_app_analytics_events WHERE user_id=s.user_id AND device_id=s.device_id
   AND received_at BETWEEN f.created_at-interval '10 minutes' AND f.created_at+interval '10 minutes' AND app_version IS NOT NULL
   ORDER BY (properties_json#>>'{session,identity,osVersion}' IS NOT NULL) DESC,abs(extract(epoch FROM received_at-f.created_at)) LIMIT 1) a ON true`;
  try {
    const { rows, complete } = await query(reader, { sql, limit: 2 });
    if (complete === false || rows.length > 1) return { state: "ambiguous" };
    const r = rows[0];
    if (
      !r?.subject ||
      !r.sid ||
      !r.failure ||
      !r.ver ||
      !r.platform ||
      !/^\d+\.\d+\.\d+$/.test(r.ver) ||
      !/^[\w.-]{1,96}$/.test(r.failure)
    )
      return unknown;
    const bound = r.bound
      ?.split(",")
      .map((key) => providers.get(key))
      .filter(Boolean)
      .join("、");
    const login = providers.get(r.login);
    const timeline = [
      r.at,
      r.local && "本地创建成功",
      r.phase && /^[\w_]{1,50}$/.test(r.phase) && r.phase,
      r.failure,
      r.duration > 0 && Math.round(r.duration / 1000) + " 秒",
      typeof r.received === "boolean" && (r.received ? "桌面已接收" : "未见桌面接收记录"),
      typeof r.acknowledged === "boolean" && (r.acknowledged ? "桌面已应答" : "未见桌面应答记录"),
      r.later_ack && "后续已应答",
      r.recovered > 0 && "后续就绪 " + (r.recovered / 1000).toFixed(1) + " 秒",
    ]
      .filter(Boolean)
      .join(" · ");
    return {
      state: "candidate",
      person: digest(["affected", r.subject]),
      version: r.ver,
      bound: bound || undefined,
      login,
      loginAt: login ? r.login_at : undefined,
      environment: [r.platform, r.os, r.ver, r.channel]
        .filter((v) => typeof v === "string" && /^[\w .()+-]{1,35}$/.test(v))
        .join(" · "),
      timeline,
    };
  } catch {
    return { state: "unavailable" };
  }
}

const sourceFile = /^(?:index\.html|(?:src|src-tauri\/src)\/(?:[\w-]+\/)*[\w.-]+\.(?:tsx?|rs|css|vue|js|json))$/;
// A matching commit is a lead, not proof that the reporter had the fix.
export function fixEvidence({ source, base }, number) {
  try {
    const commit = fixes(source, base, [number]).get(number);
    if (!commit) return;
    const files = execFileSync(
      "git",
      [
        "--no-pager",
        "--no-lazy-fetch",
        "-C",
        source,
        "show",
        "--format=",
        "--name-only",
        commit,
        "--",
        "src",
        "src-tauri/src",
        "index.html",
      ],
      { encoding: "utf8", timeout: 10000, stdio: ["ignore", "pipe", "ignore"] },
    )
      .split("\n")
      .filter((f) => sourceFile.test(f))
      .slice(0, 8);
    return { commit, files };
  } catch {
    return;
  }
}
export function inspectSource({ source, base }, { file, line, term }, version) {
  if (file && (!sourceFile.test(file) || !Number.isSafeInteger(line) || line < 1)) throw Error("invalid_source");
  if (
    !file &&
    (!term || (term.length < 3 && !/^\p{Script=Han}{2}$/u.test(term)) || term.length > 100 || /[\x00-\x1F]/.test(term))
  )
    throw Error("invalid_source");
  if (!/^[\w.-]+$/.test(base)) throw Error("invalid_source");
  const git = (...args) =>
    execFileSync("git", ["--no-pager", "--no-lazy-fetch", "-C", source, ...args], {
      encoding: "utf8",
      timeout: 12000,
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 4000000,
    });
  const refs = ["refs/remotes/origin/" + base];
  if (/^\d+\.\d+\.\d+$/.test(version)) refs.unshift("refs/remotes/origin/release/" + version, "refs/tags/v" + version);
  let ref, commit;
  for (const candidate of refs)
    try {
      commit = git("rev-parse", "--verify", candidate + "^{commit}").trim();
      ref = candidate;
      break;
    } catch {}
  if (!commit) throw Error("source_unavailable");
  const output = { ref, commit: commit.slice(0, 12) };
  if (file) {
    const rows = git("show", commit + ":" + file).split("\n");
    if (line > rows.length) throw Error("invalid_source_line");
    output.file = file;
    output.lines = rows
      .slice(Math.max(0, line - 16), line + 15)
      .map((s, i) => Math.max(1, line - 15) + i + ": " + s.slice(0, 300));
  } else {
    try {
      output.lines = git(
        "grep",
        "-n",
        "-I",
        "-F",
        "-m",
        "6",
        "-e",
        term,
        commit,
        "--",
        "src",
        "src-tauri/src",
        "index.html",
      )
        .split("\n")
        .map((s) => s.slice(commit.length + 1))
        .filter((s) => sourceFile.test(s.split(":")[0]))
        .slice(0, 20)
        .map((s) => s.slice(0, 300));
    } catch (e) {
      if (e.status !== 1) throw Error("source_search_failed");
      output.lines = [];
    }
  }
  return output;
}
