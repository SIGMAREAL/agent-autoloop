import { classifySQL, rendererSQL, reasonNames } from "./diagnostics/creation.mjs";
import { readFileSync } from "node:fs";
import { referenceFor } from "./diagnostics/audit.mjs";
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
export async function creationEvidence({ petName, at }, reader, query = queryProductionData, mechanismFile, matched) {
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
   to_char(f.created_at AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD HH24:MI:SS') AS at, floor(extract(epoch FROM f.created_at)*1000)::bigint AS failure_ms,
   to_char(s.created_at AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD HH24:MI:SS') AS started,
   (SELECT json_agg(json_build_array(to_char(e.created_at AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD HH24:MI:SS'), e.event_type, coalesce(e.metadata_json#>>'{runtimePreparation,phase}',e.metadata_json->>'stage',''),coalesce(e.status,'')) ORDER BY e.created_at)
    FROM public.petwins_creation_events e WHERE e.session_id=s.session_id AND e.user_id=s.user_id AND e.device_id=s.device_id
    AND e.created_at BETWEEN s.created_at AND s.created_at+interval '1 day') events,
   (SELECT to_char(min(e.received_at) AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD HH24:MI:SS') FROM public.petwins_app_analytics_events e
    WHERE e.user_id=s.user_id AND e.device_id=s.device_id AND e.event_type='desktop_pet.drag_released'
    AND e.received_at BETWEEN f.created_at AND s.created_at+interval '1 day') dragged,
   r.upstream,f.reason,f.error_code AS failure,f.duration_ms AS duration,f.metadata_json#>>'{runtimePreparation,phase}' AS phase,
   EXISTS(SELECT 1 FROM public.petwins_creation_events WHERE session_id=s.session_id AND user_id=s.user_id AND device_id=s.device_id AND event_type='creation_local_pet_created' AND created_at<=f.created_at) AS local,
   (SELECT duration_ms FROM public.petwins_creation_events WHERE session_id=s.session_id AND user_id=s.user_id AND device_id=s.device_id AND created_at>f.created_at AND metadata_json#>>'{runtimePreparation,phase}'='ready' ORDER BY created_at LIMIT 1) AS recovered,
   login.provider AS login,to_char(login.result_consumed_at AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD HH24:MI') AS login_at,
   (SELECT string_agg(DISTINCT provider,',' ORDER BY provider) FROM public.petwins_user_identities
       WHERE user_id=s.user_id AND created_at<=s.created_at AND (released_at IS NULL OR released_at>s.created_at)) AS bound,
   stages.received,stages.acknowledged,stages.later_ack,
   a.platform,a.app_version AS ver,coalesce(a.properties_json#>>'{session,identity,sessionId}',a.app_session_id) AS native_sid,a.properties_json#>>'{session,identity,osVersion}' AS os,
   coalesce(a.properties_json->>'distribution',a.properties_json#>>'{session,identity,distribution}') AS channel
 FROM candidates s
 LEFT JOIN LATERAL (SELECT provider,result_consumed_at FROM public.petwins_oauth_login_states
   WHERE device_id=s.device_id AND device_id<>'' AND status='completed' AND completed_at IS NOT NULL
     AND result_consumed_at BETWEEN s.created_at-interval '45 days' AND s.created_at
   ORDER BY result_consumed_at DESC LIMIT 1) login ON true
 LEFT JOIN LATERAL (SELECT e.*, ${classifySQL} reason FROM public.petwins_creation_events e WHERE session_id=s.session_id AND user_id=s.user_id AND device_id=s.device_id AND status='failed' AND nullif(error_code,'') IS NOT NULL
     AND created_at BETWEEN s.created_at AND least(s.created_at+interval '1 day',to_timestamp(${at}/1000.0)+interval '2 minutes') ORDER BY created_at DESC LIMIT 1) f ON true
 LEFT JOIN LATERAL (${rendererSQL()}) r ON true
 LEFT JOIN LATERAL (
   SELECT count(*) FILTER (WHERE created_at<=f.created_at AND metadata_json->>'stage'='prepare_received')>0 AS received,
          count(*) FILTER (WHERE created_at<=f.created_at AND metadata_json->>'stage'='ack_issued')>0 AS acknowledged,
          count(*) FILTER (WHERE created_at>f.created_at AND metadata_json->>'stage'='ack_issued')>0 AS later_ack
   FROM public.petwins_creation_events WHERE session_id=s.session_id AND user_id=s.user_id AND device_id=s.device_id AND event_type='creation_desktop_preparation_observed'
     AND nullif(metadata_json->>'requestId','')=f.metadata_json#>>'{runtimePreparation,requestId}'
 ) stages ON f.metadata_json#>>'{runtimePreparation,phase}'='await_ack'
 LEFT JOIN LATERAL (SELECT platform,app_version,app_session_id,properties_json FROM public.petwins_app_analytics_events WHERE user_id=s.user_id AND device_id=s.device_id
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
    const started = Date.parse(r.started?.replace(" ", "T") + "+08:00");
    const events = (Array.isArray(r.events) ? r.events : []).filter(
      (row) =>
        Array.isArray(row) &&
        row.length === 4 &&
        /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(row[0]) &&
        row.slice(1).every((x) => typeof x === "string" && /^[a-zA-Z0-9_.-]{0,90}$/.test(x)),
    );
    if (Number.isFinite(started)) events.unshift([r.started, "session_started", "", ""]);
    if (r.dragged) events.push([r.dragged, "device_drag", "", ""]);
    matched?.({
      owner: r.subject,
      sid: r.native_sid,
      creation: r.sid,
      failure: Number(r.failure_ms) || Date.parse(r.at?.replace(" ", "T") + "+08:00"),
      at,
      started,
    });
    const bound = r.bound
      ?.split(",")
      .map((key) => providers.get(key))
      .filter(Boolean)
      .join("、");
    const login = providers.get(r.login);
    let replay;
    if (mechanismFile) {
      try {
        const report = JSON.parse(readFileSync(mechanismFile, "utf8"));
        replay = referenceFor(report, r.upstream, r.ver) ?? referenceFor(report, r.reason, r.ver);
      } catch {
        /* An unavailable experiment must not hide the primary incident. */
      }
    }
    const timeline = [
      r.at,
      r.local && "本地创建成功",
      r.phase && /^[\w_]{1,50}$/.test(r.phase) && r.phase,
      r.failure,
      Object.hasOwn(reasonNames, r.upstream)
        ? "同请求渲染器记录了" + reasonNames[r.upstream]
        : Object.hasOwn(reasonNames, r.reason) && r.reason !== "other" && reasonNames[r.reason],
      replay,
      r.duration > 0 && Math.round(r.duration / 1000) + " 秒",
      typeof r.received === "boolean" && (r.received ? "桌面已接收" : "未见桌面接收记录"),
      typeof r.acknowledged === "boolean" && (r.acknowledged ? "桌面已应答" : "未见桌面应答记录"),
      r.later_ack && "同一请求后续已应答",
      r.recovered > 0 && "本次创建后续有就绪记录，具体尝试见交接对照",
    ]
      .filter(Boolean)
      .join(" · ");
    return {
      state: "candidate",
      primaryFailure: true,
      person: digest(["affected", r.subject]),
      version: r.ver,
      bound: bound || undefined,
      login,
      loginAt: login ? r.login_at : undefined,
      environment: [r.platform, r.os, r.ver, r.channel]
        .filter((v) => typeof v === "string" && /^[\w .()+-]{1,35}$/.test(v))
        .join(" · "),
      timeline,
      events,
    };
  } catch {
    return { state: "unavailable" };
  }
}

const sourceFile =
  /^(?:services\/api\/(?:[\w-]+\/)*[\w.-]+\.go|index\.html|(?:src|src-tauri\/src)\/(?:[\w-]+\/)*[\w.-]+\.(?:tsx?|rs|css|vue|js|json))$/;
export function inspectSource({ source, base }, { file, line, term }, version) {
  if (file && (!sourceFile.test(file) || !Number.isSafeInteger(line) || line < 1)) throw Error("invalid_source");
  if (
    !file &&
    (!term || (term.length < 3 && !/^\p{Script=Han}{2}$/u.test(term)) || term.length > 100 || /[\x00-\x1F]/.test(term))
  )
    throw Error("invalid_source");
  const { git, commit, ref } = baseline({ source, base }, version);
  const output = { ref, commit: commit.slice(0, 12) };
  if (file) {
    const rows = git("show", commit + ":" + file)
      .replace(/\n$/, "")
      .split("\n");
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
        "services/api",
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

function baseline({ source, base }, version) {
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
  return { git, commit, ref };
}
// After a rebase the tracker may still reference the earlier object. A matching subject alone is not proof.
function landedCommit(git, sha, head) {
  const id = git("rev-parse", "--verify", sha + "^{commit}").trim();
  try {
    git("merge-base", "--is-ancestor", id, head);
    return id;
  } catch (e) {
    if (e.status !== 1) throw e;
  }
  const subject = git("show", "-s", "--format=%s", id).trim();
  if (subject.length < 5 || subject.length > 250) return;
  const candidates = git("log", head, "--format=%H", "-F", "--grep=" + subject, "--max-count=4")
    .trim()
    .split("\n")
    .filter(Boolean);
  if (!candidates.length) return;
  function patch(commit) {
    const input = git(
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      commit + "^",
      commit,
      "--",
      "src",
      "src-tauri/src",
      "services/api",
      "index.html",
    );
    if (!input) return;
    return execFileSync("git", ["patch-id", "--stable"], { input, encoding: "utf8", timeout: 5000 }).split(" ")[0];
  }
  const signature = patch(id);
  if (signature) return candidates.find((c) => patch(c) === signature);
}
// Issue closures often link a commit without an issue trailer. Only show diffs on the trusted branch.
export function historyEvidence(cfg, issue, comments = []) {
  const { git, commit } = baseline(cfg);
  const named = fixes(cfg.source, cfg.base, [issue.number]).get(issue.number);
  const mentions = [issue.body, ...comments].join("\n").match(/\b[a-f0-9]{8,40}\b/gi) ?? [];
  const records = new Map();
  try {
    const paths = git(
      "grep",
      "-ilE",
      "(issues/|issue[[:space:]]*#?)" + issue.number + "([^0-9]|$)",
      commit,
      "--",
      ":(glob)openspec/**/verification.md",
    )
      .split("\n")
      .filter(Boolean)
      .slice(0, 4);
    for (const path of paths) {
      const doc = path.slice(commit.length + 1);
      if (!/^openspec\/(?:[\w.-]+\/)+verification\.md$/.test(doc)) continue;
      const original = git("log", "-1", "--diff-filter=A", "--format=%H", commit, "--", doc).trim();
      if (original) records.set(original, git("show", path).slice(0, 2100));
    }
  } catch {}
  const patches = new Map();
  for (const sha of [...new Set([named, ...records.keys(), ...mentions])].filter(Boolean).slice(0, 12)) {
    try {
      const id = landedCommit(git, sha, commit);
      if (!id || patches.has(id)) continue;
      const files = git("diff", id + "^", id, "--name-only", "--", "src", "src-tauri/src", "services/api", "index.html")
        .split("\n")
        .filter((f) => sourceFile.test(f))
        .slice(0, 8);
      if (!files.length) continue;
      const patch = git("diff", "--no-ext-diff", "--no-textconv", "-U1", id + "^", id, "--", ...files).slice(0, 3600);
      patches.set(id, {
        commit: id.slice(0, 12),
        verification: records.get(id),
        title: git("show", "-s", "--format=%as %s", id).trim().slice(0, 180),
        files,
        patch,
      });
      if (patches.size === 3) break;
    } catch {}
  }
  return [...patches.values()];
}

// Return verifiable static call sites. Symbol collisions and dynamic dispatch still require inspection.
export function traceSymbol(cfg, symbol, version) {
  if (!/^[A-Za-z_][A-Za-z_0-9]{2,79}$/.test(symbol)) throw Error("invalid_symbol");
  const { git, commit, ref } = baseline(cfg, version);
  const out = { symbol, commit: commit.slice(0, 12), ref, definitions: [], calls: [] };
  const declaration = new RegExp("\\b(?:fn|function|const|let|var|func(?:\\s*\\([^)]*\\))?)\\s+" + symbol + "\\b");
  const invokes = new RegExp("\\b" + symbol + "\\s*(?:\\?\\.)?(?:<[^;()]*>)?\\s*\\(");
  let lines;
  try {
    lines = git("grep", "-n", "-I", "-w", "-F", "-e", symbol, commit, "--", "src", "src-tauri/src", "services/api");
  } catch (e) {
    if (e.status === 1) return out;
    throw e;
  }
  for (const row of lines.split("\n")) {
    const m = row.slice(commit.length + 1).match(/^([^:]+):(\d+):(.*)$/);
    if (!m || !sourceFile.test(m[1]) || /(?:\.test\.|\.spec\.|\/__tests__\/)/.test(m[1])) continue;
    const code = m[3].trim();
    if (/^(?:\/\/|\*|\/\*)/.test(code)) continue;
    const bucket = declaration.test(code) ? out.definitions : invokes.test(code) ? out.calls : null;
    if (bucket && bucket.length < 6) bucket.push({ file: m[1], line: Number(m[2]), code: code.slice(0, 230) });
  }
  return out;
}

export function relatedChanges(cfg, term) {
  if (!/^[\p{L}\p{N}_. -]{3,65}$/u.test(term) || !term.trim()) throw Error("invalid_history_term");
  const { git, commit } = baseline(cfg);
  return git(
    "log",
    commit,
    "-i",
    "-F",
    "--grep=" + term,
    "--max-count=10",
    "--format=%h %as %s",
    "--",
    "src",
    "src-tauri/src",
    "services/api",
  )
    .split("\n")
    .filter(Boolean)
    .map((s) => s.slice(0, 180));
}

// Use only trusted repository configuration and a time range. No forwarded text goes into this query.
export async function nearbyIncidents(backend, at, github) {
  if (!backend || !Number.isSafeInteger(at) || !/^[-\w.]+\/[-\w.]+$/.test(backend.repo)) return [];
  const day = (d) => new Date(at + d * 86400000).toISOString().slice(0, 10);
  const { items } = await github("GET", "search/issues", {
    q: "repo:" + backend.repo + " is:issue created:" + day(-3) + ".." + day(3),
    per_page: "15",
  });
  return items.map(({ number, title, body, state }) => ({
    number,
    title,
    state,
    body: String(body || "").slice(0, 750),
  }));
}
