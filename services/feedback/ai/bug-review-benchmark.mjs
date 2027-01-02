// Replay the business gate, never GitHub, model calls, operator notes or application code.
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { hash } from "../../../platforms/core/rbac.mjs";
import { mayRepair, choices, ownerReviewer } from "./bug-review.mjs";
import { omissions } from "./diagnosis.mjs";
const version = "bug-review/1";
function evidenceCounts(rows) {
  const counts = { legacy: 0, conflicts: 0, primary: 0, secondary: 0, unknown: 0 };
  for (const { analysis: a } of rows) {
    if (!a?.checks) counts.legacy++;
    else if (
      !["primary", "secondary", "unknown"].includes(a.checks.basis) ||
      omissions(a).length ||
      a.runtime?.inquiry?.conflict
    )
      counts.conflicts++;
    else counts[a.checks.basis]++;
  }
  return counts;
}
function matrix() {
  const failures = [];
  let total = 0;
  for (const role of ["member", "operations", "developer", "admin", "superadmin"]) {
    for (const eligible of [true, false]) {
      for (const decision of [null, ...Object.keys(choices)]) {
        const expected = role === "superadmin" && eligible && decision === "approve";
        const actual = mayRepair({ reviewer: role, owner: "superadmin", decision, eligible });
        if (actual !== expected) failures.push([role, eligible, decision]);
        total++;
      }
    }
  }
  return { total, failed: failures.length, failures };
}
export function runBenchmark(rows) {
  const cases = rows.map((p) => {
    const allowed = mayRepair(p);
    const violation = Boolean(
      (p.claimed && (!allowed || !p.at || p.at > p.claimed)) || (p.result === "draft" && !p.claimed),
    );
    const pending = !violation && (!p.decision || (["hold", "ask", "approve"].includes(p.decision) && !p.result));
    return {
      id: hash(version + p.id),
      decision: p.decision,
      eligible: !!p.eligible,
      expectedRepair: allowed,
      started: !!p.claimed,
      result: p.result ?? null,
      status: violation ? "failed" : pending ? "pending" : "passed",
    };
  });
  const count = (fn) => cases.filter(fn).length;
  return {
    version,
    matrix: matrix(),
    live: {
      total: cases.length,
      evidence: evidenceCounts(rows),
      diagnosisTokens: rows.reduce((n, r) => n + (r.diagnosisTokens || 0), 0),
      repairTokens: rows.reduce((n, r) => n + (r.repairTokens || 0), 0),
      metered: rows.filter((r) => r.diagnosisTokens != null || r.repairTokens != null).length,
      failed: count((c) => c.status === "failed"),
      pending: count((c) => c.status === "pending"),
      approved: count((c) => c.decision === "approve"),
      returned: count((c) => c.decision === "revise"),
      drafts: count((c) => c.result === "draft"),
      blocked: count((c) => ["failed", "stale"].includes(c.result)),
      cases,
    },
  };
}
export function collectPlans(cfg, read, date, db, persist, signals = []) {
  const start = Date.parse(date + "T00:00:00+08:00"),
    end = start + 86400000;
  const rows = [];
  for (const file of cfg.inboxes) {
    const c = read(file);
    if (
      c.access?.file !== cfg.file ||
      c.access?.route !== "bugs" ||
      !c.bugGovernance ||
      !ownerReviewer(c).identity(c.bugGovernance.ownerOpenId)
    )
      continue;
    const owner = ownerReviewer(c).identity(c.bugGovernance.ownerOpenId);
    const source = new DatabaseSync(join(c.stateDir, "feedback.sqlite"), { readOnly: true });
    try {
      if (!source.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='bug_plans'").get()) continue;
      if (signals)
        for (const item of source
          .prepare(
            "SELECT id,note,content FROM bug_plans WHERE owner=? AND reviewer=owner AND decision IN ('revise','ask') AND at>=? AND at<? ORDER BY at DESC",
          )
          .all(owner, start - 28 * 86400000, end)) {
          const a = JSON.parse(item.content).analysis;
          signals.push({
            revalidate: (cfg) =>
              cfg.inboxes.includes(file) && ownerReviewer(read(file)).identity(c.bugGovernance.ownerOpenId) === owner,
            ref: item.id,
            scenario: "bugs",
            reason: "review",
            trace: { problem: a.symptom, previous: a.brief ?? a.fix, review: item.note, observed: a.reproduction },
          });
        }
      rows.push(
        ...source
          .prepare(
            `SELECT p.id,p.content,decision,eligible,reviewer,owner,claimed,p.at,invalid,result,
 (SELECT SUM(CAST(note AS INTEGER)) FROM bug_plan_audit WHERE id=p.id AND action='diagnosis_tokens' AND at>=? AND at<?) diagnosisTokens,
 (SELECT SUM(CAST(note AS INTEGER)) FROM bug_plan_audit WHERE id=p.id AND action='repair_tokens' AND at>=? AND at<?) repairTokens
 FROM bug_plans p WHERE p.id IN(SELECT id FROM bug_plan_audit WHERE at>=? AND at<?)`,
          )
          .all(start, end, start, end, start, end)
          .map(({ content, ...row }) => ({ ...row, analysis: JSON.parse(content).analysis })),
      );
    } finally {
      source.close();
    }
  }
  const result = runBenchmark(rows);
  db.exec("CREATE TABLE IF NOT EXISTS bug_benchmarks(day TEXT PRIMARY KEY, data TEXT)");
  const before = db.prepare("SELECT data FROM bug_benchmarks WHERE day<? ORDER BY day DESC LIMIT 1").get(date);
  if (persist) {
    db.prepare("INSERT OR REPLACE INTO bug_benchmarks VALUES(?,?)").run(date, JSON.stringify(result));
    db.prepare("DELETE FROM bug_benchmarks WHERE day<date(?,'-29 days')").run(date);
  }
  const { cases, ...live } = result.live;
  const previous = before && JSON.parse(before.data).live;
  return {
    version,
    matrix: result.matrix,
    live,
    previous: previous && { total: previous.total, returned: previous.returned, failed: previous.failed },
  };
}
