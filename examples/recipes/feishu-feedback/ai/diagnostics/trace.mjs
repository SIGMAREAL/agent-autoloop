import { isolate } from "./isolate.mjs";
import { isDeepStrictEqual } from "node:util";

// Callers partition by principal, process and build before constructing a trace.
// Deduplicate heartbeat retransmission only when the entire event is identical.
export function inspectTrace(events) {
  const reject = (reason) => ({ complete: false, reason, events: [] });
  if (!Array.isArray(events) || !events.length || events.length > 4096) return reject("unbounded-or-empty");
  const ordered = new Map(),
    seen = new Set();
  for (const e of events) {
    if (
      !e?.id ||
      !e.trace ||
      e.trace !== events[0].trace ||
      !Number.isSafeInteger(e.seq) ||
      e.seq < 1 ||
      e.dropped ||
      e.truncated
    )
      return reject("missing-context");
    if (ordered.has(e.seq) && !isDeepStrictEqual(ordered.get(e.seq), e)) return reject("conflict");
    ordered.set(e.seq, e);
  }
  const list = [...ordered.values()].sort((a, b) => a.seq - b.seq);
  for (const [i, e] of list.entries()) {
    if (e.seq !== i + 1 || seen.has(e.id)) return reject("sequence-gap");
    if ([e.parent, e.cause].some((k) => k != null && !seen.has(k))) return reject("missing-dependency");
    seen.add(e.id);
  }
  return { complete: true, events: list };
}

// Play back a frozen ordered history. A matching symptom without a recorded causal edge stays a hypothesis.
export async function replayTrace(events) {
  const snapshot = inspectTrace(events);
  if (!snapshot.complete) return { level: "L1", gap: snapshot.reason };
  const log = snapshot.events;
  const terminal = log.at(-1);
  const unknown = { level: "L2", gap: "missing-operation-evidence" };
  if (!terminal.resource || terminal.action !== "read" || terminal.outcome !== "missing") return unknown;
  const lifecycle = log.filter((e) => e.resource === terminal.resource);
  const removal = lifecycle.at(-2);
  if (
    lifecycle.length !== 3 ||
    lifecycle[0].action !== "commit" ||
    lifecycle[0].outcome !== "ok" ||
    removal.action !== "remove" ||
    removal.outcome !== "ok"
  )
    return unknown;
  const experiment = await isolate(["remove", "delay"], async (active) => {
    const live = new Set();
    for (const e of lifecycle) {
      if (active.includes("delay")) await Promise.resolve();
      if (e.action === "commit") live.add(e.resource);
      if (e.action === "remove" && active.includes("remove")) live.delete(e.resource);
      if (e.action === "read") return live.has(e.resource) ? "ok" : "missing";
    }
  });
  if (experiment.state !== "isolated" || experiment.factor !== "remove") return unknown;
  return terminal.cause === removal.id
    ? { level: "L4", scope: "operation", factor: experiment.factor, experiment }
    : { level: "L3", gap: "missing-cause-edge", experiment };
}
