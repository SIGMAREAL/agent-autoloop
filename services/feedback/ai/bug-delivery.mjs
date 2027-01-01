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
    g.mode === "delivery" &&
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
      (p.created &&
        !p.historical &&
        canDispatch(
          events.filter((e) => e.issue === p.number),
          g.delivery.since,
          true,
        )))
  );
}
const key = (n) => "delivery:" + n;
export async function enqueue({ c, state, rows, events, dispatch = dispatchDevelopment }) {
  if (!enabled(c)) return;
  for (const row of rows) {
    const n = row.number;
    const previous = state.get(key(n));
    if (!eligible(c, row, events) || (previous && !["failed", "publishing"].includes(previous.stage))) continue;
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
  const confirm = async (pr) => {
    if (!positive(pr.number) || pr.draft !== true || pr.state !== "open") throw Error("draft_not_confirmed");
    return save({ ...state.get(key(number)), stage: "draft", pr: pr.number, revision });
  };
  if (saved.stage === "publishing") {
    if (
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
    return confirm(await publish(c, number, saved.analysis, saved));
  }
  const attempts = (saved.attempts || 0) + 1;
  try {
    if (!saved.analysis) await save({ stage: "diagnosing", attempts, revision });
    const related = await api.candidates(issue);
    const analysis =
      (saved.revision === revision && saved.analysis) || (await investigate(c, issue, related, null, api));
    if (!analysis.ready || analysis.emergency || analysis.gap || !analysis.root || !analysis.evidence || !analysis.test)
      return save({ stage: "blocked", reason: "insufficient_evidence", analysis, revision });
    await save({ stage: "verified_cause", revision, analysis, attempts });
    const pr = await investigate(c, issue, related, analysis, api, async (proof) =>
      save({ stage: "publishing", analysis, revision, attempts, ...proof }),
    );
    return await confirm(pr);
  } catch (error) {
    const latest = state.get(key(number));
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
      verified_cause: "已定位，修复和回归验证中",
      publishing: "已验证，核对草稿 PR",
      failed: "自动修复未完成，等待重试",
      blocked: work.reason === "insufficient_evidence" ? "证据不足，待人工核对" : "自动修复暂停，待人工核对",
      draft: "草稿 PR #" + work.pr + "，待人工审核",
      existing: "已有 PR #" + work.pr + "，待人工核对",
    }[work.stage] || row.stage
  );
}
