import { reportCards, reportTable } from "./operations-view.mjs";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { saveView, loadView } from "@agent-autoloop/feishu-a2ui";
import { statsWindow } from "./new-user-drag.mjs";

export const onboardingNames = { new: "新用户", existing: "已有宠物", public: "公共宠物", issues: "异常" };
export const onboardingView = z.enum(Object.keys(onboardingNames));
export const origin = "https://maozai-ops.zhuyuxiang2xpi.workers.dev";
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
export const sections = ["MetricStrip", "Trend", "Ranking", "Records", "Notes"];
export const viewInput = z
  .object({
    metric: z.enum([...invitationMetrics, ...activityMetrics]).optional(),
    group: z.enum(["school", "channel", "system", "day"]).optional(),
    blocks: z.array(z.enum(sections)).min(1).max(5).optional(),
    chart: z.enum(["line", "bar"]).optional(),
  })
  .strict();
const digest = (s) => createHash("sha256").update(s).digest("hex");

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
export function savePlan(dir, plan) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const body = JSON.stringify(plan),
    id = digest(body);
  try {
    writeFileSync(join(dir, id + ".json"), body, { mode: 0o600, flag: "wx" });
  } catch (e) {
    if (e.code !== "EEXIST") throw e;
    loadPlan(dir, id);
  }
  return id;
}
export function loadPlan(dir, id) {
  if (!/^[a-f0-9]{64}$/.test(id)) throw Error("invalid_view");
  const body = readFileSync(join(dir, id + ".json"), "utf8");
  if (digest(body) !== id) throw Error("invalid_view");
  return JSON.parse(body);
}

export function attachView(config, args, stats, detailDir) {
  if (!config.viewStore) return stats;
  const relay = JSON.parse(readFileSync(config.cardNotifications.relayConfig, "utf8"));
  const scope = relay.directUser
    ? "dm:" + digest(relay.directUser)
    : relay.chatIds?.length === 1
      ? relay.chatIds[0]
      : null;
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
        ? "已核实去重注册 " + t.signups + " 人。"
        : "有效新注册 " +
          t.registrations +
          " 人，创建宠物 " +
          t.newUsers +
          " 人。已有拖拽 " +
          t.withDrag +
          " 人，尚无拖拽 " +
          t.withoutDrag +
          " 人。";
  const view = first
    ? loadView(config.stateDir, first.text)
    : {
        title,
        messages: [
          {
            version: "1.0",
            createSurface: {
              surfaceId: "operations",
              catalogId: "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json",
              components: [
                { id: "root", component: "Column", children: ["summary"] },
                { id: "summary", component: "Text", text: summary },
              ],
              dataModel: {},
            },
          },
        ],
      };
  const surface = view.messages[0].createSurface;
  surface.components.find((c) => c.id === "root").children.unshift("open_report");
  surface.components.push(
    { id: "link_label", component: "Text", text: "打开实时分析" },
    {
      id: "open_report",
      component: "Button",
      child: "link_label",
      variant: "primary",
      action: { functionCall: { "@call": "openUrl", args: { url } } },
    },
  );
  const card = { title, text: saveView(config.stateDir, view) };
  return {
    ...stats,
    viewUrl: url,
    ...(first || detailDir ? { uiCards: [card, ...cards.slice(1)] } : { viewCard: card }),
  };
}

export function activationReply(dir, { asOf, range, surface }) {
  const {
    MetricStrip: { totals },
    Records: { metric, headers, records },
  } = surface.createSurface.dataModel;
  const title = "邀请码注册用户 · 创建与拖拽";
  const period = "北京时间 " + range.join(" 至 ") + "，查询于 " + asOf;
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
