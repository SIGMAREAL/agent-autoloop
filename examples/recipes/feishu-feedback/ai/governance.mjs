import { createHash } from "node:crypto";
export const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const isBug = (title) => /^bug(?:\([^)\n]+\))?\s*[:：]/i.test(title);
const day = 86400000;
export function rank(events, now) {
  const people = new Map();
  for (const { person, at, kind } of events) {
    if (!person || !Number.isFinite(at) || at <= now - 14 * day || at > now || !["report", "repeat"].includes(kind))
      continue;
    const date = Math.floor((at + 8 * 3600000) / day);
    const dates = people.get(person) ?? new Map();
    dates.set(date, dates.get(date) || kind === "repeat");
    people.set(person, dates);
  }
  let n = 0;
  for (const dates of people.values()) {
    const ordered = [...dates].sort(([a], [b]) => a - b);
    n += ordered.slice(1).some(([, repeat]) => repeat) ? 2 : 1;
  }
  return { n, multiplier: 2 ** Math.min(4, Math.max(0, n - 1)) };
}
export function urgency(analysis, events = [], now = Date.now(), regression = false) {
  const { n, multiplier } = rank(events, now);
  const score = analysis.impact * multiplier;
  const priority =
    analysis.emergency || (analysis.impact === 8 && analysis.risk === "locked_out")
      ? "立即止损"
      : n >= 5 || regression || analysis.risk === "value_at_risk"
        ? "插队评估"
        : n >= 3 || score >= 8
          ? "当日排查"
          : score >= 3
            ? "本周"
            : "待排期";
  return { n, multiplier, score, priority };
}
export function priorityLabel(priority) {
  const color = {
    立即止损: "🔴",
    插队评估: "🟠",
    当日排查: "🟡",
    本周: "🔵",
    待排期: "🟢",
    P0: "🔴",
    P1: "🟠",
    P2: "🟡",
    P3: "🔵",
    P4: "🟢",
    高: "🟠",
    中: "🟡",
    低: "🟢",
    CRITICAL: "🔴",
    HIGH: "🟠",
    MEDIUM: "🟡",
    LOW: "🟢",
  }[priority.toUpperCase()];
  return color ? color + " " + priority : priority;
}
export function plan({
  issue,
  events,
  analysis,
  owner,
  now,
  pr,
  attempts = 0,
  release,
  accepted,
  commit,
  regression = false,
}) {
  const { n, multiplier, score, priority } = urgency(analysis, events, now, regression);
  const stage = regression
    ? "回归复查"
    : release
      ? accepted
        ? "已验收"
        : "待验收"
      : commit || pr?.merged_at
        ? "待发布"
        : issue.state === "closed"
          ? "已关闭待核对"
          : pr?.state === "open"
            ? "待审"
            : pr || attempts >= 2 || issue.labels.some((l) => l.name === "agent:needs-human")
              ? "人工接手"
              : analysis.ready && analysis.root && analysis.evidence && !analysis.emergency
                ? "开发"
                : analysis.gap
                  ? "待补充"
                  : "排查";
  const start = Math.min(...events.map((x) => x.at), now);
  const due = start + { 立即止损: 1, 插队评估: 4, 当日排查: 24, 本周: 168, 待排期: 336 }[priority] * 3600000;
  const check = new Date(due).toISOString().slice(0, 16) + "Z";
  return {
    number: issue.number,
    owner: issue.assignees.find((a) => a.login !== owner)?.login || issue.assignees[0]?.login || owner,
    stage,
    priority,
    score,
    n,
    multiplier,
    check,
    overdue: now > due && !["已验收", "已关闭待核对", "待审", "待发布"].includes(stage),
    events: events.length,
    analysis,
    pr: pr?.number,
    commit,
    release,
    attempts,
  };
}
export const measures = {
  intake: "收集时自动检查操作、现象和影响。回放缺项和完整样本，验证只追问缺项。",
  telemetry: "增加跨端关联标识和查询健康检查。回放查询失败、无记录和有记录三种结果，验证不会误判。",
  planning: "自动检查无人认领和到期工单。回放转交、重复上报和逾期，验证只提醒一次。",
  regression: "把复现步骤转为回归用例。分别在修复前后运行，验证先失败再通过。",
  release: "关联提交、渠道和首个包含修复的版本。回放旧版与新版反馈，防止合并即关单。",
};
export function systemic(plans) {
  const results = [];
  for (const [obstacle, action] of Object.entries(measures)) {
    const matching = plans.filter((p) => p.analysis.obstacle === obstacle);
    const issues = [...new Set(matching.map((p) => p.number))].sort((a, b) => a - b);
    if (issues.length >= 2 || matching.some((p) => p.analysis.emergency || p.analysis.impact === 8))
      results.push({ obstacle, issues, action });
  }
  return results;
}
export async function processBatch(plans, io) {
  const errors = [];
  for (const p of plans) {
    const id = digest({ ...p, attempts: undefined });
    for (const step of ["sync", "notify"]) {
      const key = step + "-" + id;
      if (io.has(key)) continue;
      try {
        await io[step](p, id);
        io.save(key);
      } catch (e) {
        errors.push(e);
      }
    }
  }
  if (errors.length) throw new AggregateError(errors, "pending governance deliveries");
}
export function allowedPatch(paths) {
  return (
    paths.length <= 24 &&
    paths.every((p) =>
      /^(?:src|tests|src-tauri\/src|src-tauri\/tests)\/(?:[\w-]+\/)*[\w-]+(?:\.[\w-]+)*\.(?:[tj]sx?|rs|css|vue|swift)$/.test(
        p,
      ),
    ) &&
    paths.some((p) => /(?:^|\/)tests\/|\.(test|spec)\./.test(p)) &&
    paths.some((p) => !/(?:^|\/)tests\/|\.(test|spec)\./.test(p))
  );
}
