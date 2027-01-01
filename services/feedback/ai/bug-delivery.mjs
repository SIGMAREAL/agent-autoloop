import { verifyRepository } from "./bug-repositories.mjs";
import { branchFor, openDraft } from "./bug-repair.mjs";
import { canDispatch } from "./bug-service.mjs";
import { dispatchDevelopment } from "./bug-events.mjs";
import { digest } from "./governance.mjs";

const positive = (n) => Number.isSafeInteger(n) && n > 0;
export function enabled(c) {
  const g = c?.bugGovernance,
    d = g?.delivery;
  return Boolean(
    g?.live === true &&
    g.mode === "review" &&
    d?.reviewer === "owner" &&
    !g.confirmation &&
    positive(d?.since) &&
    d.since >= g.since &&
    d.rule &&
    Array.isArray(d.include) &&
    d.include.every(positive),
  );
}
export function requestedCases(c, events) {
  if (!Array.isArray(events) || !events.length) throw Error("invalid_delivery_scope");
  return [
    ...new Set(
      events.map((event) => {
        const n = JSON.parse(event.detail).number;
        if (
          event.type !== "bug.develop" ||
          event.source !== c.bugGovernance.eventSource ||
          !positive(n) ||
          event.subject !== "bugs:" + c.repo + "#" + n
        )
          throw Error("invalid_delivery_scope");
        return n;
      }),
    ),
  ];
}
function eligible(c, p, events) {
  const g = c.bugGovernance;
  return (
    enabled(c) &&
    positive(p?.number) &&
    !p.closed &&
    !p.release &&
    !p.accepted &&
    !p.pr &&
    !p.commit &&
    (g.delivery.include.includes(p.number) ||
      events.some(
        (e) =>
          e.issue === p.number &&
          e.at > g.delivery.since &&
          e.bug &&
          e.decision === "duplicate" &&
          ["repeat", "report", "followup"].includes(e.kind),
      ) ||
      canDispatch(
        events.filter((e) => e.issue === p.number),
        g.delivery.since,
        true,
      ))
  );
}
const key = (n) => "delivery:" + n;
function newEvidence(n, events, previous, plan) {
  if (
    !plan ||
    plan.eligible ||
    plan.invalid ||
    plan.claimed ||
    plan.analysis.emergency ||
    (plan.decision && !["ask"].includes(plan.decision))
  )
    return;
  const fresh = caseSignals(n, events).filter((e) =>
    previous.observed ? !previous.observed.includes(e.key) : e.at > plan.created,
  );
  if (fresh.length) return digest([plan.id, fresh.map((e) => e.key).sort()]);
}
function caseSignals(n, events) {
  return events.filter(
    (e) =>
      e.issue === n &&
      e.bug &&
      e.decision === "duplicate" &&
      ["report", "repeat", "followup"].includes(e.kind) &&
      e.key,
  );
}
export async function enqueue({ c, state, rows, events, plans, dispatch = dispatchDevelopment }) {
  if (!enabled(c)) return;
  for (const row of rows) {
    const n = row.number;
    const previous = state.get(key(n));
    if (!eligible(c, row, events)) continue;
    if (previous?.stage === "proposed") {
      const plan = plans.get(previous.plan);
      const evidence = newEvidence(n, events, previous, plan);
      if (evidence) {
        await dispatch(c, n, previous.attempts, "evidence-" + evidence);
        continue;
      }
      if (!plan || plan.invalid || plan.claimed || !["approve", "revise"].includes(plan.decision)) continue;
      await dispatch(c, n, previous.attempts, "review-" + plan.id + "-" + plan.decision);
      continue;
    }
    if (previous && !["failed", "publishing"].includes(previous.stage)) continue;
    await dispatch(c, n, previous?.attempts || 0, previous?.stage);
    if (!state.get(key(n))) state.set(key(n), { stage: "queued", at: Date.now() });
  }
}
export async function develop({
  c,
  state,
  rows,
  events = [],
  number,
  api,
  investigate,
  onChange,
  plans,
  publish = openDraft,
}) {
  if (!enabled(c) || !positive(number)) throw Error("delivery_disabled");
  const save = async (value) => {
    value.at = Date.now();
    state.set(key(number), value);
    await globalThis.autoloopPersist?.();
    if (onChange && value.stage !== "publishing") await onChange(value).catch(() => console.error("progress_pending"));
    return value;
  };
  const saved = state.get(key(number)) || {};
  if (["draft", "blocked", "existing"].includes(saved.stage)) return saved;
  const p = rows.find((x) => x.number === number);
  if (!eligible(c, p, events)) return save({ stage: "blocked", reason: "ineligible" });
  const g = c.bugGovernance;
  if (g.repositories) verifyRepository(c, await api.get(""));
  const issue = await api.get("issues/" + number);
  if (
    issue.number !== number ||
    issue.pull_request ||
    issue.state !== "open" ||
    issue.labels.some((l) => l.name === "agent:needs-human") ||
    issue.assignees.some((a) => a.login !== g.owner)
  )
    return save({ stage: "blocked", reason: "manual_or_closed" });
  const [existing] = await api.get("pulls", {
    head: c.repo.split("/")[0] + ":" + branchFor(number),
    base: g.base,
    state: "all",
  });
  if (existing) return save({ stage: "existing", pr: existing.number });

  const revision = digest([issue.title, issue.body]);
  const approved = (base) => saved.plan && plans?.authorized(saved.plan, c.repo, number, revision, base);
  const confirm = async (pr) => {
    if (!positive(pr.number) || pr.draft !== true || pr.state !== "open") throw Error("draft_not_confirmed");
    plans.finish(saved.plan, "draft");
    return save({ ...state.get(key(number)), stage: "draft", pr: pr.number, revision });
  };
  if (saved.stage === "publishing") {
    if (
      !approved(saved.base) ||
      saved.revision !== revision ||
      !saved.green ||
      !saved.red ||
      !saved.analysis ||
      !saved.specs?.length ||
      !/^[0-9a-f]{40}$/.test(saved.sha)
    )
      return saved;
    const ref = await api.get("git/ref/heads/" + branchFor(number));
    if (ref?.object?.sha !== saved.sha) return saved;
    return confirm(await publish(c, number, plans.get(saved.plan).analysis, saved));
  }
  const prior = saved.plan ? plans.get(saved.plan) : null;
  if (saved.plan && (!prior || prior.repo !== c.repo || prior.number !== number || prior.invalid))
    throw Error("invalid_approval_scope");
  if (prior?.claimed) return save({ ...saved, stage: "blocked", reason: "review_used" });
  const resume = newEvidence(number, events, saved, prior);
  if (prior && !["approve", "revise"].includes(prior.decision) && !resume) return saved;
  const attempts = (saved.attempts || 0) + 1;
  try {
    if (
      prior?.decision === "approve" &&
      prior.revision === revision &&
      (await api.get("git/ref/heads/" + g.base))?.object?.sha === prior.analysis.base
    ) {
      const { analysis } = plans.claim(prior.id, c.repo, number, revision, prior.analysis.base);
      await save({ stage: "repairing", plan: prior.id, attempts, revision });
      const pr = await investigate(
        c,
        issue,
        [],
        analysis,
        api,
        async (proof) => {
          if (!approved(proof.base) || !proof.red || !proof.green) throw Error("stale_approval");
          await save({ stage: "publishing", plan: prior.id, analysis, revision, attempts, ...proof });
        },
        undefined,
        approved,
        (tokens) => plans.usage(prior.id, tokens),
        prior.id,
      );
      return await confirm(pr);
    }
    await save({ ...saved, stage: "diagnosing", revision, attempts });
    const related = await api.candidates(issue);
    const analysis = await investigate(
      c,
      issue,
      related,
      null,
      api,
      undefined,
      resume
        ? { previous: prior.analysis.brief, gap: prior.analysis.gap, note: prior.note }
        : prior?.decision === "revise"
          ? prior.note
          : undefined,
    );
    if (resume) {
      const latest = plans.get(prior.id);
      if (latest?.decision !== prior.decision || latest?.invalid || latest?.claimed) return save(saved);
    }
    const plan = plans.propose(c.repo, number, p.title || issue.title, revision, analysis);
    return await save({
      stage: "proposed",
      plan: plan.id,
      attempts,
      revision,
      observed: caseSignals(number, events).map((e) => e.key),
    });
  } catch (error) {
    const latest = state.get(key(number));
    if (latest?.stage === "repairing") {
      plans.finish(latest.plan, error.message === "stale_approval" ? "stale" : "failed");
      return save({
        ...latest,
        stage: "blocked",
        reason: error.message === "stale_approval" ? "stale" : "validation_failed",
      });
    }
    if (latest?.stage !== "publishing" && latest?.stage !== "draft")
      await save({
        ...latest,
        stage: attempts >= 2 ? "blocked" : "failed",
        attempts,
        reason: error.stage || error.code || "validation_failed",
      });
    throw error;
  }
}

export function deliveryStage(row, work) {
  if (!work || row.closed || row.release || row.pr || row.commit) return row.stage;
  return (
    {
      diagnosing: "正在排查",
      queued: "已排队，等待自动排查",
      proposed:
        {
          hold: "暂缓处理",
          decline: "无需修复",
          ask: "等待补充信息",
          approve: "已批准，等待修复",
          revise: "已打回，等待重查",
        }[work.decision] || (work.eligible === 0 ? "排查未定，有新线索时继续" : "修复方案待审核"),
      repairing: "已批准，修复和回归验证中",
      publishing: "已验证，核对草稿 PR",
      failed: "自动修复未完成，等待重试",
      blocked: work.reason === "insufficient_evidence" ? "证据不足，待人工核对" : "自动修复暂停，待人工核对",
      draft: "草稿 PR #" + work.pr + "，待人工审核",
      existing: "已有 PR #" + work.pr + "，待人工核对",
    }[work.stage] || row.stage
  );
}
