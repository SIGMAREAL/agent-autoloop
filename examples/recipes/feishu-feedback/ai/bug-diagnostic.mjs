// Join only bounded, structured signals. No raw diagnostic identifiers leave this reader.
import { replayDesktop } from "./diagnostics/desktop.mjs";
import { observation, playback, taskEvidence } from "./bug-chain.mjs";
import { createHash } from "node:crypto";

const reasons = {
  disk_full: "磁盘已满",
  locked: "数据库被锁定",
  read_only: "数据库只读",
  corrupt: "数据库文件无效",
  permission_denied: "文件访问被拒绝",
  missing_file: "所需文件不存在",
  timeout: "请求超时",
  connection: "连接失败",
  service_unavailable: "系统分享服务不可用",
  unsupported_format: "系统分享服务拒绝此格式",
};
const boundaries = {
  "renderer:webglLost": "图形上下文丢失",
  "renderer:longTask": "前台主线程任务超过 500 毫秒",
  "renderer:script": "渲染进程脚本异常",
  "renderer:rejection": "异步任务异常未处理",
  "clip:error": "主动画播放出错",
  "clip:shortInterruption": "主动画开始后 100 毫秒内被打断",
  "process:webContent": "网页内容进程终止",
  "process:report": "系统报告记录了进程异常退出",
  "process:panic": "进程记录到 panic",
};
const domains = {
  economy: "背包或经济操作",
  image: "图片处理",
  storage: "存储",
  pets: "宠物数据",
  service: "服务",
  ai: "行为决策",
  focusSession: "专注",
  desktop: "桌面",
  onboarding: "引导",
  cloud: "云端",
  textureLab: "贴图",
  share: "系统分享",
};
function describe({ operation, kind }, { scope, action = "" }) {
  const preparation = {
    "creation:awaitAck": "等待桌面确认",
    "creation:prepareDesktop": "准备桌面",
    "creation:capture": "获取运行时状态",
    "creation:awaitBox": "等待开箱",
    "creation:failed": "创建流程",
  };
  if (Object.hasOwn(preparation, operation) && ["creation", "onboarding"].includes(scope))
    return { detail: preparation[operation] + (kind === "timeout" ? "超时" : "失败"), level: "boundary" };
  if (operation === "notification:cancelFoodBowl" && scope === "feeding")
    return {
      detail: "取消空碗提醒失败，" + (Object.hasOwn(reasons, kind) ? reasons[kind] : "错误未分类"),
      level: "boundary",
    };
  const stage = Object.hasOwn(boundaries, operation) ? boundaries[operation] : null;
  if (stage) {
    if (operation.startsWith("clip:") && !["interaction", "performance"].includes(scope)) return;
    if (operation.startsWith("process:") && !["startup", "creation", "onboarding", "performance"].includes(scope))
      return;
    return { detail: stage, level: "boundary" };
  }
  if (!/^[A-Za-z]+:[A-Za-z.]{1,80}$/.test(operation)) return;
  const domain = operation.split(":")[0];
  if (!Object.hasOwn(domains, domain)) return;
  const open = operation === "economy:openInventoryItem" || operation === "economy:openInventoryItem.afterCommit";
  const share = operation === "share:systemService";
  const relates = open
    ? action === "inventory.open"
    : share
      ? action.endsWith(".share")
      : operation === "economy:exchangeMaterialToCoin"
        ? action === "inventory.exchange"
        : scope === "feeding"
          ? operation.includes("FoodBowl")
          : scope === "creation" && ["pets", "image", "onboarding"].includes(domain);
  if (!relates) return;
  const specific = Object.hasOwn(reasons, kind);
  const step = open
    ? operation.endsWith(".afterCommit")
      ? "打开物品事务提交后，刷新快照"
      : "打开物品"
    : domains[domain];
  // Only an operation-specific native rejection can establish the immediate cause.
  const direct =
    specific &&
    (open || share || operation === "economy:exchangeMaterialToCoin") &&
    !["timeout", "connection"].includes(kind);
  return {
    detail: step + "失败，" + (specific ? reasons[kind] : "错误未分类"),
    level: direct ? "direct" : "boundary",
    postCommit: operation.endsWith(".afterCommit"),
    kind,
  };
}

function queryPlan({ text = "", platform, appVersion, at, scope }) {
  const ids = [...text.matchAll(/(?:反馈(?:编号|ID)|feedback[ _-]?id)[：:#\s]*([a-z0-9_-]{8,80})(?![a-z0-9_-])/gi)];
  if (ids.length > 1) return;
  const exact = ids.length === 1;
  const matchText = !exact && text.trim().length >= (platform && appVersion ? 6 : 12);
  const anonymous = !exact && !matchText;
  if (anonymous && (!platform || !appVersion)) return;
  const filter = exact
    ? "id::text='" + ids[0][1] + "'"
    : "encode(sha256(convert_to(btrim(content),'UTF8')),'hex')='" +
      createHash("sha256").update(text.trim()).digest("hex") +
      "'";
  // The trip uses a separate business ID. Require one outstanding job on this account and device.
  const travel = scope === "travel" && !anonymous;
  const late = travel
    ? `(SELECT count(*) FROM public.petwins_travel_sessions trip
    JOIN public.petwins_travel_postcard_jobs job ON job.user_id=trip.user_id
    AND job.device_id=trip.device_id AND job.local_travel_id=trip.local_travel_id
    WHERE trip.user_id=t.user_id AND trip.device_id=t.device
    AND trip.return_at_client_ms BETWEEN t.anchor-172800000 AND t.anchor-600000
    AND job.created_at<=to_timestamp(t.anchor/1000.0)
    AND (job.completed_at IS NULL OR job.completed_at>to_timestamp(t.anchor/1000.0)))`
    : "0";
  const clock = "to_timestamp(" + at + "/1000.0)";
  const target = anonymous
    ? null
    : ` SELECT user_id,created_at,diagnostics->>'deviceId' AS device,diagnostics->>'sessionId' AS sid,
 floor(extract(epoch FROM created_at)*1000) AS anchor
 FROM public.petwins_feedback WHERE ${filter} AND diagnostics IS NOT NULL
 AND diagnostics->>'sessionId'<>'' AND diagnostics->>'deviceId'<>''
 ${appVersion ? "AND diagnostics->>'appVersion'='" + appVersion + "'" : ""}
 ${platform ? "AND diagnostics->>'platform'='" + platform + "'" : ""}
 AND created_at BETWEEN ${clock}-interval '24 hours' AND ${clock}+interval '2 minutes' LIMIT 2`;
  const prior = "properties_json#>'{processIncident,previousProcess}'";
  // A recovery is emitted by the successor process. Its envelope does not own the fault.
  const sql = `WITH stream AS (
 SELECT user_id,device_id,app_session_id AS emitter,coalesce(${prior}#>>'{identity,sessionId}',app_session_id) AS sid,
 coalesce(${prior},properties_json->'session') AS snapshot,
 coalesce(${prior}#>>'{identity,appVersion}',app_version) AS version,
 coalesce(${prior}#>>'{identity,platform}',platform) AS platform,
 properties_json#>>'{processIncident,systemReport,capturedAtMs}' AS reported,
 properties_json#>>'{processIncident,panic,captured}' AS panic
 FROM public.petwins_app_analytics_events
 WHERE ((event_type='app.process_heartbeat' AND source IN ('native_process','previous_session_recovery')) OR event_type='app.process_ended')
 AND received_at BETWEEN ${clock}-interval '${anonymous ? "10 minutes" : "25 hours"}' AND ${clock}+interval '24 hours'
 AND (source<>'previous_session_recovery' OR ${prior} IS NOT NULL)
 )${
   anonymous
     ? ""
     : `, target AS (
${target})`
 }
 SELECT s.sid, s.emitter, s.version, s.platform,s.user_id::text AS owner,s.device_id AS device,
 ${anonymous ? at : "t.anchor"} AS anchor,s.snapshot->'recentFaults' AS faults,s.snapshot->'telemetryIntegrity' AS integrity,
 s.snapshot->>'lastWebContentTerminationAtMs' AS terminated,
 s.snapshot->>'lastSeenAtMs' AS seen, s.panic, s.reported, ${late} AS late
 FROM stream s ${anonymous ? "" : "JOIN target t ON t.user_id=s.user_id AND t.device=s.device_id AND (t.sid=s.sid OR t.sid=s.emitter)"}
 WHERE coalesce(s.snapshot#>>'{identity,distribution}','') NOT IN ('dev','qa','internal')
 AND s.snapshot#>>'{identity,sessionId}'=s.sid
 ${anonymous ? "AND s.version='" + appVersion + "' AND s.platform='" + platform + "'" : "AND (SELECT count(*) FROM target)=1"}
 AND (${travel ? "abs((s.snapshot->>'lastSeenAtMs')::numeric-t.anchor)<300000 OR " : ""}s.snapshot->'recentFaults' IS NOT NULL OR s.snapshot->>'lastWebContentTerminationAtMs' IS NOT NULL OR s.panic='true' OR s.reported IS NOT NULL)
 LIMIT 101`;
  return { sql, exact, target };
}
export async function diagnostics(input, read, actions) {
  const { appVersion, platform, at } = input;
  if (
    !Number.isSafeInteger(at) ||
    at <= 0 ||
    (platform && !["macos", "windows", "ios"].includes(platform)) ||
    (appVersion && !/^\d+\.\d+\.\d+$/.test(appVersion))
  )
    return;
  const plan = queryPlan(input);
  if (!plan) return;
  const { rows, complete } = await read(plan.sql);
  if (complete === false || !rows || rows.length >= 101) return { state: "unavailable" };
  const task = await taskEvidence(input.scope, plan.target, read).catch(() => undefined);
  if (!rows.length) {
    if (task)
      return {
        state: plan.exact ? "linked" : "candidate",
        count: 1,
        level: plan.exact ? task.level : "boundary",
        detail: task.detail,
      };
    if (!plan.exact && input.text && platform && appVersion) return diagnostics({ ...input, text: "" }, read, actions);
    return;
  }
  const { sid, device, owner, anchor } = rows[0];
  if (
    !/^[A-Za-z0-9_-]{16,128}$/.test(sid) ||
    !device ||
    !owner ||
    !Number.isSafeInteger(+anchor) ||
    Math.abs(at - anchor) > 86400000
  )
    return;
  if (
    rows.some(
      (r) =>
        r.sid !== sid ||
        r.device !== device ||
        r.owner !== owner ||
        r.anchor !== anchor ||
        (appVersion && appVersion !== r.version) ||
        (platform && platform !== r.platform),
    )
  )
    return;
  const diagnosis =
    plan.exact &&
    rows.every((r) => r.emitter === sid && r.version === rows[0].version && r.platform === rows[0].platform)
      ? await replayDesktop(rows, +anchor)
      : undefined;
  const faults = new Map();
  let recoveredFrame = 0;
  if (task) faults.set("task", { ...task, time: +anchor, job: true });
  for (const r of rows) {
    const items = Array.isArray(r.faults) ? r.faults.slice(-10) : [];
    if (input.scope === "travel" && Number(r.late) === 1)
      faults.set("late", {
        level: "boundary",
        time: +anchor,
        detail: "同账号同设备有一笔旅行到期超过十分钟，反馈时照片任务尚未归档",
      });
    if (r.reported) items.push({ atMs: r.reported, operation: "process:report" });
    if (r.terminated) items.push({ atMs: r.terminated, operation: "process:webContent" });
    if (r.panic === "true") items.push({ atMs: r.seen, operation: "process:panic" });
    for (const f of items) {
      if (!Number.isSafeInteger(+f?.atMs) || anchor - f.atMs < 0 || anchor - f.atMs > 300000) continue;
      if (f.operation === "render:presented") recoveredFrame = Math.max(recoveredFrame, +f.atMs);
      const info = observation(f, input, anchor - f.atMs) ?? playback(f, input.scope) ?? describe(f, input);
      if (info) faults.set([f.atMs, f.operation, f.kind].join("/"), { ...info, time: +f.atMs });
    }
  }
  for (const [key, value] of faults)
    if (value.render && key.includes("render:incompleteFrame") && value.time <= recoveredFrame) faults.delete(key);
  if (!faults.size)
    return diagnosis
      ? {
          state: "linked",
          count: 1,
          level: "boundary",
          diagnosis,
          detail: diagnosis.detail + "，仅限该操作，未证明反馈根因",
        }
      : undefined;
  const evidence = [...faults.values()].sort((a, b) => b.time - a.time);
  const primary =
    evidence.find((e) => e.postCommit && e.level === "direct") ??
    evidence.find((e) => e.level === "direct") ??
    evidence[0];
  let linked = false;
  if (actions && (input.action || ["creation", "onboarding"].includes(input.scope))) {
    const ph = await actions(sid, +anchor, owner).catch(() => []);
    linked =
      ph.filter(
        ([id, ms, action, trail]) =>
          id === sid &&
          (!input.action || action === input.action) &&
          ms <= anchor &&
          Math.abs(ms - primary.time) <= 15000 &&
          /^(?:\d+:[A-Za-z]+>){0,5}\d+:(?:Failed|Error)$/.test(trail),
      ).length === 1;
  }
  const conflict = evidence.some(
    (e) =>
      e.level === "direct" &&
      e.detail !== primary.detail &&
      !(primary.postCommit && primary.kind === e.kind && Math.abs(primary.time - e.time) <= 1000),
  );
  const recovered = rows.some((r) => r.emitter && r.emitter !== sid);
  const direct =
    plan.exact &&
    !recovered &&
    (linked || primary.job === true || primary.measured === true) &&
    primary.level === "direct" &&
    !conflict;
  return {
    state: plan.exact && !recovered ? "linked" : "candidate",
    ...(diagnosis ? { diagnosis } : {}),
    count: faults.size,
    level: direct ? "direct" : "boundary",
    detail:
      (recovered ? "上一进程补传，" : "") +
      primary.detail +
      (linked ? "，同会话 15 秒内记录到操作失败" : "") +
      (direct ? "" : "，与反馈的因果关系待核实"),
  };
}
