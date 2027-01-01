import { metrics } from "../../../packages/a2ui/design.mjs";
import { createHash } from "node:crypto";
import { readProduction } from "./production-data.mjs";

export const local = (value) => new Date(value).toLocaleString("sv-SE", { timeZone: "Asia/Shanghai" });
const cell = (value) =>
  String(value)
    .replaceAll("|", "\\|")
    .replace(/[\r\n]/g, " ");

export function queryWindow({ from, to } = {}, at = new Date().toISOString()) {
  const now = Date.parse(at);
  const parse = (value, end = false) => {
    if (typeof value !== "string") throw new Error("invalid_date_range");
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      const n = Date.parse(value + "T00:00:00+08:00");
      if (!Number.isFinite(n) || local(n).slice(0, 10) !== value) throw new Error("invalid_date_range");
      return n + (end ? 86400000 : 0);
    }
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?$/.test(value))
      throw new Error("invalid_date_range");
    const n = Date.parse(/(?:Z|[+-]\d{2}:\d{2})$/.test(value) ? value : value + "+08:00");
    if (!Number.isFinite(n)) throw new Error("invalid_date_range");
    return n;
  };
  const start = from ? parse(from) : parse(to ? local(parse(to)).slice(0, 10) : local(now).slice(0, 10));
  const end = Math.min(to ? parse(to, true) : now, now);
  if (!Number.isFinite(now) || start >= end) throw new Error("invalid_date_range");
  return { from: new Date(start).toISOString(), to: new Date(end).toISOString() };
}

export function statsWindow({ days, from, to } = {}, at = new Date().toISOString()) {
  if (days !== undefined) {
    if (from !== undefined || to !== undefined || !Number.isInteger(days) || days < 1 || days > 3660)
      throw Error("invalid_date_range");
    from = local(Date.parse(at) - (days - 1) * 86400000).slice(0, 10);
  }
  const range = queryWindow({ from, to }, at);
  if (Date.parse(range.to) - Date.parse(range.from) > 3660 * 86400000) throw Error("invalid_date_range");
  return range;
}

export async function queryOperationsStats(config, args, signal, details = false) {
  const range = statsWindow(args);
  const stats = await readProduction(
    config,
    { mode: "stats", ...range, details, includeActivity: args.includeActivity === true },
    signal,
  );
  if (!!stats.details !== details || !stats.totals || !Array.isArray(stats.daily)) throw Error("ops_query_unavailable");
  return stats;
}

export function channelCode(value) {
  const v = String(value || "")
    .trim()
    .toLowerCase();
  if (["官网", "website", "direct", "standalone"].includes(v)) return "website";
  if (["应用商店", "app store", "app-store", "appstore", "mas"].includes(v)) return "app-store";
  if (!v || ["unknown", "未上报"].includes(v)) return "unknown";
  return v;
}
export const channelName = (value) => ({ website: "官网", "app-store": "应用商店", unknown: "未上报" })[value] || value;

export function systemVersion(os, platform) {
  return os === "未上报"
    ? os
    : /^(macos|darwin)$/i.test(platform || "") && !/mac/i.test(os)
      ? `macOS ${os}`
      : /^windows$/i.test(platform || "") && !/windows/i.test(os)
        ? `Windows ${os}`
        : os;
}

export const creationFields = ["newUsers", "withDrag", "withoutDrag"];
export const creationSummary = (counts) =>
  creationFields.map((key) => `${metrics[key]} ${counts[key]} 人`).join("，") + "。";
export const creationResult = (n) => (n > 0 ? `是（拖拽 ${n} 次）` : metrics.withoutDrag);

export function newUserDragReport(snapshot, args = {}) {
  const { petName = "", onlyWithoutDrag = false, channel } = args;
  const now = Date.parse(snapshot.at);
  const range = snapshot.range || queryWindow(args, snapshot.at);
  const start = Date.parse(range.from),
    end = Date.parse(range.to);
  const users = new Map(
    snapshot.users
      .filter((u) => !u.isTest && Date.parse(u.createdAt) >= start && Date.parse(u.createdAt) < end)
      .map((u) => [u.id, u]),
  );
  const sessions = new Map();
  for (const s of snapshot.sessions) {
    if (!users.has(s.userId) || !(Date.parse(s.createdAt) >= start && Date.parse(s.createdAt) < end)) continue;
    const key = JSON.stringify([s.userId, s.deviceId, s.localPetId || s.sessionId]);
    if (!sessions.has(key) || Date.parse(sessions.get(key).createdAt) > Date.parse(s.createdAt)) sessions.set(key, s);
  }
  const stats = new Map((snapshot.dragStats || []).map((s) => [JSON.stringify([s.userId, s.deviceId, s.petKey]), s]));
  const identities = new Map(snapshot.identities.map((i) => [i.deviceId, i]));
  const rowUsers = new Map(),
    rows = [];
  for (const [id] of users) {
    const mine = [...sessions.values()].filter((s) => s.userId === id);
    const devices = (snapshot.devices || []).filter((d) => d.userId === id).map((d) => ({ ...d, createdAt: null }));
    for (const s of mine.length ? mine : devices.length ? devices : [{ createdAt: null }]) {
      const stat = stats.get(JSON.stringify([id, s.deviceId, s.localPetId || s.sessionId]));
      const drags = new Map(
        (snapshot.drags || [])
          .filter(
            (e) =>
              s.createdAt &&
              s.deviceId &&
              e.deviceId === s.deviceId &&
              Date.parse(e.receivedAt) > Date.parse(s.createdAt) &&
              Date.parse(e.receivedAt) >= start &&
              Date.parse(e.receivedAt) < end,
          )
          .map((e) => [e.id, e]),
      );
      const identity = identities.get(s.deviceId) || {},
        os = identity.osVersion || "未上报";
      const code = channelCode(identity.distribution);
      const row = {
        user: `用户${createHash("sha256").update(id).digest("hex").slice(0, 8)}`,
        newUser: true,
        pet: s.createdAt ? s.petName || "未命名" : "未创建",
        os: systemVersion(os, identity.platform),
        app: identity.appVersion || "未上报",
        channel: channelName(code),
        channelCode: code,
        channelEvidence: {
          distribution: identity.distribution || null,
          observedAt: identity.distributionObservedAt || null,
        },
        createdAt: s.createdAt,
        dragCount: stat?.count ?? drags.size,
        lastDragAt: stat
          ? stat.lastAt
          : [...drags.values()].map((e) => e.receivedAt).sort((a, b) => Date.parse(b) - Date.parse(a))[0] || null,
      };
      rows.push(row);
      rowUsers.set(row, id);
    }
  }
  const summarize = (items) => {
    const all = new Set(items.map((r) => rowUsers.get(r))),
      success = new Set(items.filter((r) => r.dragCount > 0).map((r) => rowUsers.get(r)));
    return { newUsers: all.size, withDrag: success.size, withoutDrag: all.size - success.size };
  };
  const allChannels = !channel || ["all", "全部"].includes(channel.toLowerCase());
  const population = rows.filter((r) => allChannels || r.channelCode === channelCode(channel));
  const successful = new Set(population.filter((r) => r.dragCount > 0).map((r) => rowUsers.get(r)));
  const selected = population.filter(
    (r) =>
      (!petName || r.pet.toLowerCase().includes(petName.toLowerCase())) &&
      (!onlyWithoutDrag || !successful.has(rowUsers.get(r))),
  );
  const summary = summarize(population);
  const channels = Object.fromEntries(
    [...new Set(rows.map((r) => r.channelCode))].map((c) => [c, summarize(rows.filter((r) => r.channelCode === c))]),
  );
  const period =
    args.from || args.to
      ? `${local(start)} 至 ${local(end)}（结束不含）`
      : `${local(now).slice(0, 10)} 截至北京时间 ${local(now).slice(11, 16)}`;
  const text = [
    `${period}${allChannels ? "" : "，渠道：" + channelName(channelCode(channel))}，${creationSummary(summary)}`,
    "口径：所选时段有宠物创建记录的用户，排除标记测试用户，按用户去重；同一设备在开始创建后、统计截止前有拖拽记录就算创建成功。渠道取时段内最近一次客户端明确上报。",
    "",
    `| 宠物 | 系统版本 | APP | 渠道 | ${metrics.withDrag} |`,
    "| --- | --- | --- | --- | --- |",
    ...selected.map(
      (r) =>
        `| ${cell(r.pet)} | ${cell(r.os)} | ${cell(r.app)} | ${cell(r.channel)} | ${creationResult(r.dragCount)} |`,
    ),
    ...(selected.length ? [] : ["未找到匹配记录。"]),
    ...selected
      .filter((r) => !r.dragCount || petName)
      .map(
        (r) =>
          `${cell(r.pet)}（${r.user}）：创建 ${r.createdAt ? local(r.createdAt) : "尚无记录"}；最后拖拽 ${r.lastDragAt ? local(r.lastDragAt) : "无"}。`,
      ),
  ].join("\n");
  return {
    date: local(start).slice(0, 10),
    asOf: snapshot.at,
    timezone: "Asia/Shanghai",
    range,
    summary,
    channels,
    rows: selected,
    text,
  };
}

export async function queryNewUserDrag(config, args = {}, signal) {
  const window = queryWindow(args);
  const snapshot = await readProduction(
    config,
    { mode: "report", from: args.from || args.to ? window.from : "", to: args.to ? window.to : "" },
    signal,
  );
  if (snapshot.error) throw new Error("ops_query_unavailable");
  return newUserDragReport(snapshot, args);
}
