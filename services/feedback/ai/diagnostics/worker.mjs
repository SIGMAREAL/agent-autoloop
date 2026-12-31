import { inspectTrace } from "./trace.mjs";

const ref = (value) => typeof value === "string" && /^[a-f0-9]{32}$/.test(value);

// Accept only the structured projection. A caller's return is not delivery of the business result.
export function workerEvidence(rows) {
  const streams = new Map(),
    operations = [];
  let gaps = 0;
  for (const e of rows) {
    if (e?.msg !== "diagnostic.worker" || e.schema_version !== 2) continue;
    if (
      !ref(e.stream_ref) ||
      !ref(e.event_ref) ||
      !ref(e.attempt_ref) ||
      !ref(e.task_ref) ||
      !Number.isSafeInteger(e.event_sequence) ||
      e.event_sequence < 1
    ) {
      gaps++;
      continue;
    }
    const events = streams.get(e.stream_ref) ?? [];
    events.push({
      trace: e.stream_ref,
      id: e.event_ref,
      seq: e.event_sequence,
      task: e.task_ref,
      attempt: e.attempt_ref,
      owner: e.parent_attempt_ref,
      boundary: e.boundary,
      action: e.stage,
      outcome: e.outcome,
      code: e.cause_code,
      resource: e.resource_ref,
      terminal: e.terminal,
    });
    streams.set(e.stream_ref, events);
  }
  for (const events of streams.values()) {
    if (events.length > 4096) {
      gaps++;
      continue;
    }
    const start = Math.min(...events.map((e) => e.seq));
    const checked = inspectTrace(events.map((e) => ({ ...e, seq: e.seq - start + 1 })));
    if (!checked.complete) {
      gaps++;
      continue;
    }
    const owners = new Map(),
      children = new Set(),
      candidates = [];
    let invalid = false;
    for (const e of checked.events) {
      if (e.boundary === "queue") continue;
      if (!["task", "resource"].includes(e.boundary) || typeof e.terminal !== "boolean") {
        invalid = true;
        break;
      }
      if (e.boundary === "task" && e.outcome === "started" && !e.terminal) {
        if (owners.has(e.attempt) || children.has(e.attempt)) {
          invalid = true;
          break;
        }
        owners.set(e.attempt, { ...e, done: false });
        continue;
      }
      const transfer = e.boundary === "resource";
      const owner = owners.get(transfer ? e.owner : e.attempt);
      if (!owner || owner.done || owner.task !== e.task) {
        invalid = true;
        break;
      }
      if (transfer) {
        if (!e.terminal || children.has(e.attempt) || owners.has(e.attempt)) {
          invalid = true;
          break;
        }
        children.add(e.attempt);
      } else if (e.terminal) owner.done = true;
      if (!e.terminal || !["error", "timeout", "cancelled"].includes(e.outcome)) continue;
      const direct = e.code === "timeout" && e.outcome === "timeout" && (!transfer || ref(e.resource));
      candidates.push({
        level: direct ? "L4" : "L2",
        scope: transfer ? "transfer" : "call",
        owner,
        detail: direct ? "调用实际返回截止时间超限" : "调用失败，未确定更早原因",
      });
    }
    if (invalid) {
      gaps++;
      continue;
    }
    for (const { owner, ...c } of candidates) {
      if (!owner.done) {
        gaps++;
        continue;
      }
      operations.push(c);
    }
  }
  return { gaps, operations };
}
