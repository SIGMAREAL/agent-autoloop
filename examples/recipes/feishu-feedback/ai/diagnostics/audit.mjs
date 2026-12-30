import { projectAttempt } from "./desktop.mjs";
import { replayCheckpoints } from "./checkpoints.mjs";
import { attribute, verifiedRules } from "./incident.mjs";
import { creationQuery, summarizeCreation, reasonNames } from "./creation.mjs";
import { verifyMechanisms } from "./probes.mjs";

export async function audit({ start, end, query, driver, scratch }) {
  const { rows, complete } = await query({ sql: creationQuery(start, end), limit: 1000 });
  if (complete !== true || !Array.isArray(rows)) throw Error("incomplete scan, narrow the time window");
  const covered = (row) => !driver?.version || (row.versions?.length === 1 && row.versions[0] === driver.version);
  const trials = await verifyMechanisms(rows.filter(covered), driver, scratch);
  const release = verifiedRules(driver);
  const cache = new Map();
  const sessions = [];
  for (const raw of rows) {
    const row = summarizeCreation({ ...raw, facts: (raw.facts ?? []).map(projectAttempt) });
    const mechanisms = covered(row)
      ? row.errors.map(([key]) => key).filter((key) => trials[key]?.state === "isolated")
      : [];
    const diagnosis = attribute(row, release);
    const verification = diagnosis.level === "L4" ? "confirmed" : mechanisms.length ? "mechanism-only" : "insufficient";
    const checkpoints = await replayCheckpoints(row.facts, driver, cache);
    sessions.push({ ...row, mechanisms, verification, checkpoints, diagnosis });
  }
  return { start, end, cutoff: rows[0]?.cutoff, sessions, trials };
}

// Surface only an allowlisted summary of the operator's offline comparison. No report fields become instructions.
export function referenceFor(report, key, version) {
  if (
    !/^\d+\.\d+\.\d+$/.test(version) ||
    !report?.versions?.includes(version) ||
    !/^[a-f0-9]{40}$/.test(report.revision)
  )
    return;
  const trial = report.trials?.[key];
  if (!Object.hasOwn(reasonNames, key) || trial?.state !== "isolated" || !trial.trials?.length) return;
  const scope = trial.scope === "mechanism" ? "桌面流程" : "本地等价条件";
  return scope + "已复现相关机制（" + reasonNames[key] + "），未证实该用户的根因";
}
