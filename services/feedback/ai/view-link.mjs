import { reportCards, reportTable } from "./operations-view.mjs";
import { readFileSync } from "node:fs";
import { origin, savePlan, loadPlan, pageScope } from "../../../packages/a2ui/pages.mjs";
export { origin, savePlan, loadPlan };
import { z } from "zod";
import {
  compose,
  metrics,
  unit,
  saveView,
  loadView,
  reportSections,
  reportView,
  withReportLink,
} from "@agent-autoloop/a2ui";
import { statsWindow } from "./new-user-drag.mjs";

export const onboardingNames = { new: "新用户", existing: "已有宠物", public: "公共宠物", issues: "异常" };
export const onboardingView = z.enum(Object.keys(onboardingNames));

export const invitationMetrics = ["signups", "uses", "accounts", "at_creation", "unverified"];
export const activityMetrics = [
  "newUsers",
  "withDrag",
  "withoutDrag",
  "registrations",
  "registeredCreators",
  "activeUsers",
  "interactingUsers",
];
export const sections = Object.keys(reportSections);
export const viewInput = z
  .object({
    metric: z.enum([...invitationMetrics, ...activityMetrics]).optional(),
    group: z.enum(["school", "channel", "system", "day"]).optional(),
    blocks: z.array(z.enum(sections)).min(1).max(sections.length).optional(),
    chart: z.enum(["line", "bar"]).optional(),
  })
  .strict();

export function viewPlan(args, scope, detail) {
  const { days, from, to, invitationCodes } = args;
  if (args.onboardingView && !args.onboarding) throw Error("invalid_onboarding_view");
  if (args.onboarding) {
    if (invitationCodes !== undefined || args.includeActivity || args.view) throw Error("incompatible_onboarding_view");
    const period = days !== undefined || from || to ? { days, from, to } : { days: 7 };
    statsWindow(period);
    return {
      source: "onboarding",
      detail: false,
      scope,
      period,
      ...(args.onboardingView ? { onboardingView: onboardingView.parse(args.onboardingView) } : {}),
      blocks: ["Journey"],
    };
  }
  const invite = invitationCodes !== undefined;
  if (invite && !detail) throw Error("invalid_detail_scope");
  const layout = viewInput.parse(args.view ?? {});
  const period = days !== undefined || from || to ? { days, from, to } : invite ? {} : { days: 1 };
  if (Object.values(period).some(Boolean)) statsWindow(period);
  const fields = invite ? [...invitationMetrics, "newUsers", "withDrag", "withoutDrag"] : activityMetrics;
  const metric = fields.includes(layout.metric) ? layout.metric : fields[0];
  const group =
    layout.group === "day"
      ? "day"
      : invitationMetrics.includes(metric)
        ? "school"
        : !["newUsers", "withDrag", "withoutDrag"].includes(metric)
          ? "day"
          : layout.group === "system" && detail
            ? "system"
            : "channel";
  let blocks = [...new Set(layout.blocks ?? ["MetricStrip", "Trend", "Ranking", "Notes"])].filter(
    (k) => k !== "Records" || detail,
  );
  if (!blocks.some((k) => k !== "Notes")) blocks = ["MetricStrip", ...blocks];
  return {
    scope,
    detail,
    source: invite ? "invitations" : "activity",
    period,
    invitationCodes,
    metric,
    group,
    blocks,
    chart: layout.chart || "line",
    includeActivity: !!args.includeActivity || ["activeUsers", "interactingUsers"].includes(metric),
  };
}
// Never sum per-day or per-code users to construct a deduplicated total.
export function reportBlocks(plan, stats) {
  const { metric } = plan;
  const isJourney = plan.source === "onboarding";
  if (plan.onboardingView === "issues") return [];
  const totals = (plan.onboardingView ? stats.flows?.[plan.onboardingView] : stats)?.totals;
  if (!totals) return [];
  const labels = isJourney ? { people: "进入引导", completed: "已完成", inactive: "超时未继续" } : metrics;
  const invite = invitationMetrics.includes(metric);
  if (invite && Array.isArray(stats.invitations) && !stats.invitations.some((row) => row.found)) return [];
  const fields = isJourney
    ? Object.keys(labels)
    : [
        ...new Set([
          metric,
          ...(invite ? ["signups", "accounts", "uses"] : ["newUsers", "withDrag", "withoutDrag", "registrations"]),
        ]),
      ];
  const items = fields
    .filter((k) => Number.isSafeInteger(totals[k]) && totals[k] >= 0)
    .slice(0, 3)
    .map((k) => ({ label: labels[k], value: totals[k], unit: unit(k) }));
  const blocks = [];
  for (const component of isJourney ? ["MetricStrip"] : plan.blocks) {
    if (component === "MetricStrip" && items.length) blocks.push({ component, payload: { items } });
    if (
      component === "Trend" &&
      stats.daily?.length > 1 &&
      stats.daily.length <= 31 &&
      stats.daily.every((d) => Number.isSafeInteger(d[metric]) && d[metric] >= 0 && /^\d{4}-\d\d-\d\d$/.test(d.date))
    ) {
      blocks.push({
        component,
        payload: {
          label: metrics[metric] + " · 每日" + unit(metric) + "数",
          type: plan.chart,
          values: stats.daily.map((d) => ({ label: d.date.slice(5), value: d[metric] })),
        },
      });
    }
    if (component === "Ranking" && invite && plan.group === "school" && stats.invitations) {
      const rows = stats.invitations.filter((r) => r.found && Number.isSafeInteger(r[metric]) && r[metric] >= 0);
      // A school may have several codes. Only the live view has distinct users across them.
      if (
        rows.length < 2 ||
        rows.some((r) => !r.label || r.label.length > 30) ||
        new Set(rows.map((r) => r.label)).size !== rows.length
      )
        continue;
      const values = rows
        .sort((a, b) => b[metric] - a[metric])
        .slice(0, 10)
        .map((r) => ({ label: r.label, value: r[metric] }));
      blocks.push({
        component,
        payload: { label: metrics[metric] + (rows.length > 10 ? " · 前 10 名" : ""), type: "bar", values },
      });
    }
  }
  return blocks;
}
export function attachView(config, args, stats, detailDir) {
  const presentation = args.presentation ?? "answer";
  if (presentation === "answer" || presentation === "daily") {
    const { uiCards, viewCard, viewUrl, ...data } = stats;
    return { ...data, presentation };
  }
  if (presentation === "report") return { ...stats, presentation };
  if (!config.viewStore || presentation !== "dashboard") throw Error("dashboard_unavailable");
  const relay = JSON.parse(readFileSync(config.cardNotifications.relayConfig, "utf8"));
  const scope = pageScope({ user: relay.directUser, chat: relay.chatIds?.length === 1 ? relay.chatIds[0] : undefined });
  if (!scope || (detailDir && scope !== config.operationsDetailChatId)) throw Error("invalid_view_scope");
  const plan = viewPlan(args, scope, Boolean(detailDir));
  const url = origin + "/v/" + savePlan(config.viewStore, plan);
  const cards = stats.uiCards || [];
  const first = cards[0];
  const title =
    plan.source === "onboarding"
      ? "新手引导 · " + (onboardingNames[plan.onboardingView] || "路径与流失")
      : first?.title || (plan.source === "invitations" ? "邀请码使用与注册" : "运营数据");
  const t = stats.totals;
  const summary =
    plan.source === "onboarding"
      ? stats.summary
      : plan.source === "invitations"
        ? t.signups + " 人在注册时填码。"
        : "有效新注册 " +
          t.registrations +
          " 人，创建宠物 " +
          t.newUsers +
          " 人。已有拖拽 " +
          t.withDrag +
          " 人，尚无拖拽 " +
          t.withoutDrag +
          " 人。";
  const view = first ? withReportLink(loadView(config.stateDir, first.text), url) : reportView(title, summary, url);
  if (first) delete view.messages[0].createSurface.dataModel.inline;
  compose(view, reportBlocks(plan, stats), 1);
  const card = { title, text: saveView(config.stateDir, view) };
  return {
    ...stats,
    presentation,
    viewUrl: url,
    ...(first || detailDir ? { uiCards: [card, ...cards.slice(1)] } : { viewCard: card }),
  };
}

export function activationReply(dir, { asOf, range, surface }) {
  const {
    MetricStrip: { totals },
    Records,
    Ranking,
  } = surface.createSurface.dataModel;
  const title = "邀请码注册用户 · 创建与拖拽";
  const period = "北京时间 " + range.join(" 至 ") + "，查询于 " + asOf;
  if (Ranking) {
    const { group, metric, ranking } = Ranking;
    const rows = ranking.map(({ key, newUsers, withDrag, withoutDrag }) => ({ key, newUsers, withDrag, withoutDrag }));
    return { totals, period, breakdown: { group, metric, rows } };
  }
  const { metric, headers, records } = Records;
  const summary =
    "仅看这些邀请码核实的注册账号。创建宠物 " +
    totals.newUsers +
    " 人，已有拖拽 " +
    totals.withDrag +
    " 人，尚无拖拽 " +
    totals.withoutDrag +
    " 人。";
  const label = { newUsers: "创建明细", withDrag: "已有拖拽", withoutDrag: "尚无拖拽" }[metric];
  const table = records.length
    ? reportTable(label, headers, records)
    : reportTable("统计", ["创建人数", "有拖拽", "无拖拽"], [[totals.newUsers, totals.withDrag, totals.withoutDrag]]);
  let uiCards;
  try {
    uiCards = reportCards(dir, title, period, summary, [table]);
  } catch (e) {
    if (e.message !== "operations_detail_range_too_large") throw e;
    uiCards = reportCards(dir, title, period, summary + "请打开实时分析查看明细。", [
      reportTable("统计", ["创建人数", "有拖拽", "无拖拽"], [[totals.newUsers, totals.withDrag, totals.withoutDrag]]),
    ]);
  }
  return { totals, uiCards, period };
}
