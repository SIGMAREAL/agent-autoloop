import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";

import { z } from "zod";
import { queryProductionData } from "../feishu-feedback/ai/production-data.mjs";
import {
  channelCode,
  channelName,
  local,
  queryOperationsStats,
  systemVersion,
} from "../feishu-feedback/ai/new-user-drag.mjs";
import { invitationQuery } from "../feishu-feedback/ai/invitation-stats.mjs";
import {
  activityMetrics,
  invitationMetrics,
  viewInput,
  onboardingView,
  origin,
} from "../feishu-feedback/ai/view-link.mjs";
import { schoolLabels } from "../feishu-feedback/ai/school-labels.mjs";

const dragFields = ["newUsers", "withDrag", "withoutDrag"];
const validEdit = viewInput.extend({
  days: z.number().int().min(1).max(3660).optional(),
  where: z
    .object({
      school: z.string().min(1).max(84).optional(),
      channel: z.string().max(48).optional(),
      system: z.string().max(128).optional(),
    })
    .strict()
    .optional(),
});
export function editPlan(plan, input) {
  if (plan.source === "onboarding") {
    const { days, onboardingView: tab } = z
      .object({ days: validEdit.shape.days, onboardingView: onboardingView.optional() })
      .strict()
      .parse(input ?? {});
    return { ...plan, ...(days ? { period: { days } } : {}), ...(tab ? { onboardingView: tab } : {}) };
  }
  const edit = validEdit.parse(input ?? {});
  const { days, where, ...opts } = edit;
  const v = { ...plan, ...opts };
  if (days) v.period = { days };
  if (where) v.where = where;
  const invite = v.source === "invitations";
  if (!v.detail && (invite || v.blocks.includes("Records"))) throw Error("forbidden");
  if (!invite && (v.where?.school || v.group === "school" || invitationMetrics.includes(v.metric)))
    throw Error("invalid_group");
  if (invite && !invitationMetrics.includes(v.metric) && !dragFields.includes(v.metric)) throw Error("invalid_metric");
  if (invite && v.group === "school" && dragFields.includes(v.metric)) v.group = "channel";
  if (v.where?.channel || v.where?.system || v.group === "channel" || v.group === "system") {
    if (!dragFields.includes(v.metric)) {
      if (v.where?.channel || v.where?.system) throw Error("incompatible_group_filter");
      v.group = invitationMetrics.includes(v.metric) ? "school" : "day";
    }
  }
  if (!v.detail && (v.group === "system" || v.where?.system || v.where?.channel)) throw Error("forbidden");
  if (
    !v.blocks.some((k) => k !== "Notes" && (k !== "Records" || !["activeUsers", "interactingUsers"].includes(v.metric)))
  )
    v.blocks = ["MetricStrip", ...v.blocks];
  if (!v.blocks.length || new Set(v.blocks).size !== v.blocks.length) throw Error("invalid_blocks");
  if (["activeUsers", "interactingUsers"].includes(v.metric)) v.includeActivity = true;
  return v;
}
const day = (t) => local(t).slice(0, 10);
const val = (t) => (t ? local(t) : "未上报");
function group(items, key) {
  const by = new Map();
  for (const i of items) {
    const k = key(i);
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(i);
  }
  return by;
}
function byDay(rows, from, to, time, metrics) {
  const buckets = group(rows, (r) => day(time(r))),
    records = [];
  const first = from ? day(from) : [...buckets.keys()].sort()[0] || day(to);
  const stop = Date.parse(to) - 1;
  for (let d = Date.parse(first + "T00:00:00+08:00"); d <= stop; d += 86400000) {
    const date = day(d);
    records.push({ date, ...metrics(buckets.get(date) || []) });
  }
  return records;
}
function invitationCounts(list) {
  const accounts = group(
    list.filter((x) => x.id),
    (x) => x.id,
  );
  let signups = 0,
    at_creation = 0,
    unverified = 0;
  for (const hits of accounts.values()) {
    if (hits.some((r) => r.signup)) signups++;
    else if (hits.some((r) => r.signup === null)) unverified++;
    if (hits.some((r) => r.context === "first_pet_bootstrap")) at_creation++;
  }
  return { signups, accounts: accounts.size, uses: list.length, at_creation, unverified };
}
const userFields = (r) => [r.name, r.id, r.phone, r.email];
const identity = ["昵称", "用户 ID", "手机号", "邮箱"];
export function invitationData(result, labels, plan) {
  const key = (r) => labels[r.code] || r.code,
    match = (r) => !plan.where?.school || plan.where.school === key(r);
  const rows = result.details.filter(match);
  const schools = group(rows, key);
  for (const r of result.invitations.filter(match)) if (!schools.has(key(r)) && r.found) schools.set(key(r), []);
  const ranking = Array.from(schools, ([key, hits]) => ({ key, ...invitationCounts(hits) }));
  const daily = byDay(rows, result.from, result.to || result.at, (r) => r.redeemed, invitationCounts);
  const valid = rows.filter((r) => r.id);
  const verified = new Set(valid.filter((r) => r.signup).map((r) => r.id));
  const records = valid
    .filter((r) =>
      plan.metric === "signups"
        ? r.signup
        : plan.metric === "at_creation"
          ? r.context === "first_pet_bootstrap"
          : plan.metric === "unverified"
            ? r.signup === null && !verified.has(r.id)
            : true,
    )
    .map((r) => [
      key(r),
      r.code,
      r.signup
        ? "注册时认证"
        : r.context === "first_pet_bootstrap"
          ? "创建时补填"
          : r.signup === null
            ? "待核验"
            : "登录时用码",
      val(r.redeemed),
      val(r.registered),
      ...userFields(r),
    ]);
  return {
    totals: invitationCounts(rows),
    ranking,
    daily,
    fields: invitationMetrics,
    records,
    headers: ["学校", "邀请码", "使用环节", "用码时间", "注册时间", ...identity],
    note:
      "按用码时间统计，注册通过首次登录记录或授权回调核实。有效账号按合并后的账号去重，跨校合计也去重。登录、创建宠物时补填和待核验不计入注册。用码次数包含无效账号记录。明细逐次列出有效用码。" +
      (result.invitations.some((x) => !x.found) ? "未找到的邀请码未计入。" : ""),
  };
}
function creationCounts(list) {
  const all = new Set(list.map((r) => r.id)),
    dragged = new Set(list.filter((r) => r.drags > 0).map((r) => r.id));
  return { newUsers: all.size, withDrag: dragged.size, withoutDrag: all.size - dragged.size };
}
function channel(d) {
  const c = channelCode(d?.channel);
  return ["website", "app-store", "unknown"].includes(c) ? channelName(c) : "其他";
}
function sessions(details) {
  const devices = new Map(details.devices.map((d) => [d.id + "/" + d.device, d]));
  return details.sessions.map((s) => {
    const d = devices.get(s.id + "/" + s.device);
    return { ...s, channel: channel(d), system: systemVersion(d?.os || "未上报", d?.platform), version: d?.app };
  });
}
export function activityData(stats, plan, eligible) {
  const { group: dimension, metric, where = {} } = plan;
  const details = plan.detail ? stats.details : null;
  const filtered = !!eligible || !!where.channel || !!where.system;
  const list = details
    ? sessions(details).filter(
        (s) =>
          (!eligible || eligible.has(s.id)) &&
          (!where.channel || s.channel === where.channel) &&
          (!where.system || s.system === where.system),
      )
    : [];
  const totals = filtered ? creationCounts(list) : stats.totals;
  const daily = filtered
    ? byDay(list, stats.range.from, stats.range.to, (r) => r.created, creationCounts)
    : stats.daily;
  const ranking = details
    ? Array.from(
        group(list, (r) => r[dimension]),
        ([key, items]) => ({ key, ...creationCounts(items) }),
      )
    : Object.entries(stats.channels).map(([code, m]) => ({ key: code === "other" ? "其他" : channelName(code), ...m }));
  const fields = filtered ? dragFields : activityMetrics.filter((k) => Object.hasOwn(totals, k));
  const users = new Map(details?.accounts.map((x) => [x.id, x]) || []);
  const dragged = new Set(list.filter((r) => r.drags > 0).map((r) => r.id));
  let headers = [],
    records = [];
  if (details && dragFields.includes(metric)) {
    headers = ["宠物", "创建时间", "系统版本", "APP", "渠道", "创建后拖拽", "最后拖拽", ...identity];
    records = list
      .filter((s) => metric === "newUsers" || (metric === "withDrag" ? s.drags > 0 : !dragged.has(s.id)))
      .map((s) => [
        s.pet,
        val(s.created),
        s.system,
        s.version,
        s.channel,
        s.drags ? "有 · " + s.drags + " 次" : "无",
        s.lastDrag ? val(s.lastDrag) : "无",
        ...userFields(users.get(s.id) || { id: s.id }),
      ]);
  } else if (details && ["registrations", "registeredCreators"].includes(metric)) {
    headers = ["注册时间", "登录方式", "有创建", ...identity];
    records = details.accounts
      .filter((r) => r.registration && (metric === "registrations" || r.creator))
      .map((r) => [val(r.registered), r.provider, r.creator ? "有" : "无", ...userFields(r)]);
  }
  return {
    totals,
    daily,
    ranking,
    fields,
    headers,
    records,
    note:
      (eligible ? "仅看所选邀请码已核实注册用户在观察期内的创建。" : "") +
      "创建人数按账号去重，排除测试与恢复。该设备在创建后至查询结束前有拖拽即算成功。各天、各渠道分别去重，不直接相加。活跃含启动、唤起与心跳，互动含拖拽与添粮。",
  };
}

export function surface(plan, data) {
  const { metric, blocks, group: dim } = plan;
  const fields = [metric, ...data.fields.filter((k) => k !== metric)].slice(0, 4);
  const daily = data.daily;
  const rankFields =
    dim === "channel" || dim === "system" ? [metric, ...dragFields.filter((k) => k !== metric)] : fields;
  const ranking =
    dim === "day" ? daily.map((x) => ({ ...x, key: x.date })) : [...data.ranking].sort((a, b) => b[metric] - a[metric]);
  const datasets = {
    MetricStrip: {
      totals: data.totals,
      fields,
      metric,
      series: Object.fromEntries(fields.map((k) => [k, daily.map((d) => d[k])])),
    },
    Trend: { metric, chart: daily.map((d) => ({ date: d.date, total: d[metric] })) },
    Ranking: { ranking, fields: rankFields, group: dim, metric },
    Records: { metric, headers: data.headers, records: data.records },
    Notes: { note: data.note },
  };
  const enabled = blocks.filter((k) => k !== "Records" || (plan.detail && data.headers?.length));
  return {
    version: "1.0",
    createSurface: {
      surfaceId: "operations",
      catalogId: origin + "/catalog/operations/v1",
      components: [
        { id: "root", component: "Column", children: enabled.map((k) => "part_" + k) },
        ...enabled.map((k) => ({ id: "part_" + k, component: k, payload: { "@path": "/" + k } })),
      ],
      dataModel: Object.fromEntries(enabled.map((k) => [k, datasets[k]])),
    },
  };
}
export async function liveData(ai, plan, signal) {
  if (plan.source === "onboarding") {
    const { onboardingData } = await import("./onboarding.mjs");
    return onboardingData(ai, plan, signal);
  }
  let result,
    eligible,
    period = plan.period;
  const cfg = ai.operationsStats,
    inv = plan.source === "invitations";
  if (inv) {
    const db = new DatabaseSync(join(ai.stateDir, "feedback.sqlite"), { readOnly: true });
    let labels;
    try {
      labels = schoolLabels(db, cfg.invitationLabels);
    } finally {
      db.close();
    }
    const { sql, from, to } = invitationQuery({ ...period, invitationCodes: plan.invitationCodes }, labels, true);
    const res = await queryProductionData(cfg, { sql, limit: 1 }, signal);
    const r = res.rows?.[0];
    if (!res.complete || !r || r.details.length > 10000) throw Error("query_incomplete");
    const matched = (x) => !plan.where?.school || plan.where.school === (labels[x.code] || x.code);
    if (!Array.isArray(r.invitations) || !r.invitations.some((x) => x.found && matched(x)))
      throw Error("unknown_school");
    if (invitationMetrics.includes(plan.metric)) result = invitationData({ ...r, from, to }, labels, plan);
    else {
      eligible = new Set(r.details.filter((x) => x.signup && matched(x) && x.id).map((x) => x.id));
      if (!from) period = { from: day(r.details.at(-1)?.redeemed || r.at) };
    }
  }
  if (!result)
    result = activityData(
      await queryOperationsStats(cfg, { ...period, includeActivity: plan.includeActivity }, signal, plan.detail),
      plan,
      eligible,
    );
  const { scope, invitationCodes, ...layout } = plan;
  return {
    layout,
    asOf: local(Date.now()),
    range: [result.daily[0]?.date, result.daily.at(-1)?.date],
    surface: surface(plan, result),
  };
}
