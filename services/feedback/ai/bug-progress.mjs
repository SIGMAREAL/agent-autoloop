// Send status transitions with the existing A2UI view and the hub's durable delivery keys.
import { planNotice } from "./bug-review-view.mjs";
import { messageView, saveView } from "@agent-autoloop/a2ui";
import { issueCard } from "./bug-status.mjs";
import { digest } from "./governance.mjs";
export function progressNotices(c, rows, known, events = [], getPlan = () => null) {
  const since = c.bugGovernance.notifySince;
  if (!Number.isSafeInteger(since) || since <= 0) return [];
  const cards = new Map();
  function add(key, render) {
    if (!known(key) && !cards.has(key)) cards.set(key, { ...render(), key, fyi: true });
  }
  for (const event of events) {
    if (!event.bug || event.at < since || event.decision !== "needs_info") continue;
    add(digest(["gap", event.key]), () => {
      const time = new Date(event.at).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false });
      const view = messageView(
        "Bug 需要补充信息",
        time +
          " 的反馈尚未建单。" +
          (event.kind === "query"
            ? "查询暂时不可用，需要重新核对。"
            : "请补充在哪个产品、做了什么操作、遇到了什么现象。"),
      );
      return { title: view.title, text: saveView(c.stateDir, view) };
    });
  }
  for (const row of rows) {
    const repo = row.repo ?? c.repo,
      pr = row.pr;
    const notify = (kind, version, stage, detail) =>
      add(digest(["bug-progress", repo, row.number, kind, version]), () =>
        issueCard(c.stateDir, repo, { ...row, stage, detail }, false),
      );
    for (const e of events) {
      if (e.repo !== repo || e.issue !== row.number || !e.bug || e.at < since) continue;
      if (e.decision === "created") notify("created", e.key, "已创建工单");
      if (e.decision === "duplicate") notify("duplicate", e.key, "已关联已有工单");
    }
    const fresh = row.fresh || row.work?.at >= since || Date.parse(row.updatedAt) >= since;
    const managed = pr?.headRefName === "bug-feedback/" + row.number;
    if (row.accepted) {
      if (fresh) notify("accepted", row.release, "已验收");
      continue;
    }
    if (row.release || row.ready) continue;
    if (row.closed || pr?.state === "MERGED" || pr?.state === "CLOSED") {
      if (fresh) notify("done", [pr?.number, pr?.state, row.closed], row.stage);
      continue;
    }
    if (pr && pr.state === "OPEN") {
      if (pr.isDraft && (managed || fresh))
        notify(
          "draft",
          [pr.number, pr.headRefOid],
          "草稿 PR #" + pr.number + " · 待人工审核",
          [
            row.work?.verified && row.work.sha === pr.headRefOid
              ? "本地同一用例修复前失败、修复后通过。"
              : "请核对修复范围和测试结果。",
            ["FAILURE", "ERROR"].includes(pr.checks)
              ? "GitHub 检查未通过。"
              : pr.checks === "SUCCESS"
                ? "GitHub 检查已通过。"
                : "GitHub 检查结果待确认。",
          ].join("\n"),
        );
      else if (fresh) notify("review", [pr.number, pr.headRefOid, pr.review, pr.checks], row.stage);
      continue;
    }
    const work = row.work;
    if (work?.stage === "proposed" && work.plan) {
      const p = getPlan(work.plan);
      if (p && !p.invalid && p.repo === repo && p.number === row.number) {
        if (!p.decision || p.decision === "ask" || p.decision === "hold")
          add(digest(["repair-plan", p.id, p.decision, p.at]), () => planNotice(c, p));
        else notify("decision", [p.id, p.decision], row.stage);
      }
      continue;
    }
    if (work && work.at >= since && (work.stage !== "publishing" || Date.now() - work.at > 600000)) {
      const detail =
        work.stage === "blocked"
          ? work.reason === "stale"
            ? "工单或代码基线已变更，原审批失效，请重新核对方案。"
            : work.reason === "manual_or_closed"
              ? "工单由人工接手。"
              : work.reason === "insufficient_evidence"
                ? "尚不能安全确认修复范围，请核对复现条件。"
                : "未通过自动修复或测试检查，请人工核对。"
          : undefined;
      const link = work.stage === "draft" && work.pr ? { linked: true, number: work.pr } : undefined;
      if (link)
        add(digest(["bug-progress", repo, row.number, "draft", [link.number, work.sha]]), () =>
          issueCard(c.stateDir, repo, { ...row, pr: link }, false),
        );
      else notify("work", [work.stage, work.attempts], row.stage, detail);
    }
  }
  return [...cards.values()];
}
