import { inspectTrace, replayTrace } from "./trace.mjs";

const actions = {
  "resource.acquire": "资源获取",
  "ui.action": "界面操作",
  "resource.load": "资源加载",
  "resource.decode": "资源解码",
  "resource.release": "资源释放",
  "storage.read": "读取",
  "storage.write": "写入",
  "network.request": "网络请求",
  "render.frame": "渲染",
  "clip.play": "动画播放",
};

// Replay recorded transitions, not an invented call stack. No payload or raw identifier leaves this adapter.
function reduce(events) {
  const checked = inspectTrace(events);
  const incomplete = { level: "L1", scope: "operation", detail: "操作链不完整，无法判断丢失位置" };
  if (!checked.complete) return incomplete;
  const open = new Map();
  const closed = new Set();
  let root, firstFailure;
  // Native child pairs can be flushed before a parent. Check delivery continuity independently of execution order.
  const observed = checked.events.map((e) => e.observed).sort((a, b) => a - b);
  if (observed.some((n, i) => !Number.isSafeInteger(n) || n < 1 || (i > 0 && n !== observed[i - 1] + 1)))
    return incomplete;
  for (const event of checked.events) {
    const { span, parent, action, phase } = event;

    if (phase === "started") {
      if (open.has(span) || closed.has(span) || (parent && !open.has(parent)) || (!parent && root)) return incomplete;
      if (!parent) root = span;
      open.set(span, event);
      continue;
    }
    const start = open.get(span);
    if (
      !start ||
      start.action !== action ||
      start.parent !== parent ||
      start.context !== event.context ||
      start.resource !== event.resource ||
      (!event.parent && start.time > event.time) ||
      [...open.values()].some((e) => e.parent === span)
    )
      return incomplete;
    if (phase === "failed" && !firstFailure) firstFailure = event;
    open.delete(span);
    closed.add(span);
  }
  if (open.size) return incomplete;
  const last = checked.events.at(-1);
  if (last.span !== root) return incomplete;
  if (last.phase === "finished") return;
  if (last.phase === "cancelled" && last.outcome !== "busy") return;
  const detail = actions[last.action];
  if (last.outcome === "busy" && last.phase === "cancelled" && last.action === "ui.action")
    return { level: "L4", scope: "operation", detail: detail + "因已有操作占用而取消" };
  if (firstFailure?.parent)
    return {
      level: "L3",
      scope: "operation",
      detail: actions[firstFailure.action] + "失败后" + detail + "也失败，需核实错误传播",
    };
  return {
    level: "L2",
    scope: "operation",
    detail: detail + (last.outcome === "receipt_failed" ? "的回执阶段失败" : "失败"),
  };
}

function collected(rows, anchor) {
  const groups = new Map();
  for (const r of rows) {
    if (!Array.isArray(r?.faults)) continue;
    for (const f of r.faults.slice(-10)) {
      const c = f?.causal;
      if (
        f?.operation !== "operation:observed" ||
        !c ||
        !Number.isSafeInteger(f.atMs) ||
        f.atMs > anchor ||
        anchor - f.atMs > 300000 ||
        !/^[a-f0-9]{32}$/.test(c.traceId) ||
        !/^[a-f0-9]{16}$/.test(c.spanId) ||
        (c.parentSpanId != null && !/^[a-f0-9]{16}$/.test(c.parentSpanId)) ||
        !Object.hasOwn(actions, c.name) ||
        !["started", "finished", "failed", "cancelled"].includes(c.phase)
      )
        continue;
      const group = groups.get(c.traceId) ?? [];
      group.push({
        trace: c.traceId,
        id: c.spanId + (c.phase === "started" ? "" : "-end"),
        span: c.spanId,
        parent: c.parentSpanId,
        seq: c.sequence,
        context: c.contextRef,
        resource: c.resourceId,
        missing: f.exception?.kind === "missing_lease",
        phase: c.phase,
        action: c.name,
        outcome: c.outcome,
        time: f.atMs,
        observed: f.observationSequence,
        dropped:
          r.integrity?.droppedCommands !== 0 ||
          !(r.integrity.lastSequence >= f.observationSequence) ||
          r.faults.some((x) => x?.integrity?.failed > 0),
      });
      groups.set(c.traceId, group);
    }
  }
  return [...groups.values()];
}
export function desktopEvidence(rows, anchor) {
  const results = collected(rows, anchor).map(reduce).filter(Boolean);
  if (results.length > 1) return { level: "L2", scope: "operation", detail: "同一窗口存在多条异常操作，无法唯一归因" };
  return results[0];
}

// A lease is scoped to one process. Do not infer that the last release caused the failure:
// the coordinator may have additional owners or a missing transition.
export async function replayDesktop(rows, anchor) {
  if (!Number.isSafeInteger(anchor)) return;
  const result = desktopEvidence(rows, anchor);
  const lifecycle = new Map();
  for (const events of collected(rows, anchor)) {
    const checked = inspectTrace(events);
    if (!checked.complete || reduce(events)?.level === "L1") continue;
    for (const e of checked.events) {
      if (!/^[a-f0-9]{32}$/.test(e.resource)) continue;
      const action = { "resource.acquire": "commit", "resource.release": "remove", "storage.read": "read" }[e.action];
      if (!action || e.phase === "started") continue;
      const list = lifecycle.get(e.resource) ?? [];
      list.push({
        trace: e.resource,
        id: e.id,
        resource: e.resource,
        order: e.observed,
        action,
        outcome: e.phase === "finished" ? "ok" : e.missing && e.phase === "failed" ? "missing" : "unknown",
      });
      lifecycle.set(e.resource, list);
    }
  }
  const matches = [];
  for (const list of lifecycle.values()) {
    list.sort((a, b) => a.order - b.order);
    if (list.some((x, i) => i && list[i - 1].order === x.order)) continue;
    const experiment = await replayTrace(list.map((e, i) => ({ ...e, seq: i + 1 })));
    if (experiment.level === "L3") matches.push(experiment);
  }
  if (matches.length === 1 && result?.level === "L2")
    return {
      level: "L3",
      scope: "operation",
      detail: "同一资源先获取、后释放，再读取时租约不存在，缺直接因果证据",
      experiment: matches[0].experiment,
    };
  return result;
}

// The SQL reader selects a single account, device, build, process and request digest.
// Drop even opaque correlation keys before exporting a report.
export function projectAttempt({ observations, ...fact }) {
  if (!Array.isArray(observations) || !observations.length) return fact;
  if (observations.length > 64) return { ...fact, chain: { level: "L1", truncated: true } };
  const rows = observations.map((e) => ({
    integrity: { lastSequence: Number(e.last), droppedCommands: e.lost === false ? 0 : 1 },
    faults: [
      {
        atMs: Number(e.stamp),
        observationSequence: Number(e.observed),
        operation: "operation:observed",
        causal: {
          traceId: e.trace,
          spanId: e.span,
          parentSpanId: e.parent ?? undefined,
          name: e.action,
          phase: e.phase,
          sequence: Number(e.seq),
          outcome: e.outcome,
        },
      },
    ],
  }));
  const anchor = Math.max(...rows.map((r) => r.faults[0].atMs));
  if (!Number.isSafeInteger(anchor) || anchor <= 0) return fact;
  const result = desktopEvidence(rows, anchor);
  const terminal = observations.filter((e) => !e.parent && e.phase !== "started");
  const resourceFailed =
    terminal.length === 1 &&
    terminal[0].action === "resource.load" &&
    terminal[0].phase === "failed" &&
    observations.length === 2 &&
    observations.every((e) => e.lost === false && Number(e.stamp) > 0);
  return {
    ...fact,
    chain: { level: result?.level ?? "L1", resourceFailed, ...(result ? { detail: result.detail } : {}) },
  };
}
