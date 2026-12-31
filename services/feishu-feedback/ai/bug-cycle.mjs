import { digest, plan, rank, processBatch, systemic } from "./governance.mjs";
import { canDispatch, buildNotice } from "./bug-service.mjs";
import { branchFor } from "./bug-repair.mjs";
const pending = {
  impact: 3,
  related: [],
  next: "检查已有关联、首个异常点和证据缺口",
  test: "复现原始操作并复核预期",
  obstacle: "none",
  ready: false,
};
export async function cycle({ c, state, api, send, events, commits, investigate, now }) {
  const g = c.bugGovernance;
  if (g.live !== true || !Number.isFinite(g.since)) throw Error("activation_required");
  const groups = new Map(),
    plans = [],
    jobs = [],
    errors = [];
  async function once(key, text) {
    const id = digest(key);
    if (state.get(id)) return;
    await send(text, id);
    state.set(id, true);
  }
  for (const e of events) {
    if (e.at <= g.since || !e.bug) continue;
    if (!e.issue) {
      await once(
        e.key,
        "Bug 待分诊 · " +
          (e.kind === "query" ? "诊断查询未完成，请先检查查询链路。" : "请补充操作步骤和实际现象。") +
          " 负责人 " +
          g.owner +
          "，反馈时间 " +
          new Date(e.at).toISOString(),
      );
      continue;
    }
    if (!Number.isSafeInteger(e.issue) || e.issue < 1) throw Error("invalid_number");
    if (!groups.has(e.issue)) groups.set(e.issue, []);
    groups.get(e.issue).push(e);
  }
  for (const [n, rows] of groups) {
    try {
      const active = canDispatch(rows, g.since, g.live);
      if (!active) {
        await once(
          ["linked", n, rows.length, rank(rows, now).n],
          "收到已有工单 #" +
            n +
            " 的补充线索，近 14 天新增有效样本 " +
            rank(rows, now).n +
            "，权重 ×" +
            rank(rows, now).multiplier +
            "。未改动历史工单。https://github.com/" +
            c.repo +
            "/issues/" +
            n,
        );
        continue;
      }
      const issue = await api.get("issues/" + n);
      if (issue.pull_request || issue.number !== n) throw Error("unexpected_issue");
      const branch = branchFor(n);
      const [pr] = await api.get("pulls", { head: c.repo.split("/")[0] + ":" + branch, base: g.base, state: "all" });
      const checkpoint = state.get("release:" + n) || {};
      const revision = digest([n, issue.title, issue.body, ...(g.nodeBin ? [g.nodeBin] : [])]);
      const saved = state.get(revision) || {};
      const attempts = saved.attempts || 0;
      const analysis = saved.analysis || pending;
      const p = plan({
        issue,
        events: rows,
        analysis,
        attempts,
        owner: g.owner,
        now,
        pr,
        commit: commits.get(n),
        ...checkpoint,
        regression: !!checkpoint.at && rows.some((e) => e.at > checkpoint.at && ["report", "repeat"].includes(e.kind)),
      });
      plans.push(p);
      if (((p.stage === "排查" && !saved.analysis) || p.stage === "开发") && attempts < 2)
        jobs.push({ p, issue, revision, saved });
    } catch (e) {
      errors.push(e);
    }
  }
  plans.sort(
    (a, b) => Number(b.analysis.emergency) - Number(a.analysis.emergency) || b.score - a.score || a.number - b.number,
  );
  state.set("queue", plans);
  try {
    await processBatch(plans, {
      has: (k) => state.get(k),
      save: (k) => state.set(k, true),
      sync: api.sync,
      notify: (p, key) => send(buildNotice(p, c.repo), key),
    });
  } catch (e) {
    errors.push(e);
  }
  for (const group of systemic(plans)) {
    state.set("improve:" + group.obstacle, group);
    await once(
      group,
      "自动化改进建议 · " + group.issues.map((n) => "#" + n).join("、") + "\n" + group.action + "\n负责人 " + g.owner,
    );
  }
  const job = jobs.sort((a, b) => plans.indexOf(a.p) - plans.indexOf(b.p))[0];
  if (job && !errors.length) {
    const { issue, revision, saved } = job;
    try {
      const related = await api.candidates(issue);
      const result = await investigate(c, issue, related, saved.analysis, api);
      if (!saved.analysis) state.set(revision, { analysis: result, attempts: 0 });
      else state.set(revision, { ...saved, pr: result.number, attempts: 2 });
    } catch (e) {
      state.set(revision, { ...saved, attempts: (saved.attempts || 0) + 1, failure: e.code || e.name });
      errors.push(e);
    }
  }
  if (errors.length) throw new AggregateError(errors, "bug_worker_failed");
  return { tracked: plans.length, investigated: job ? 1 : 0 };
}
