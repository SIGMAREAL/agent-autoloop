// A lab fault class, a later retry, or an incomplete stream cannot prove what happened in the field.
import test from "node:test";
import assert from "node:assert/strict";
import { attribute, verifiedRules } from "../diagnostics/incident.mjs";
import { replayTrace, inspectTrace } from "../diagnostics/trace.mjs";
import { validateReadQuery } from "../production-data.mjs";
import { creationQuery } from "../diagnostics/creation.mjs";

const failed = { source: "renderer", reason: "disk", attempt: 4, exact: true, version: "1.0.0", account: true };
const release = { version: "1.0.0", rules: new Set(["disk"]) };
test("an exact recorded denial certifies only the operation and cannot explain another attempt", () => {
  const r = attribute(
    {
      errors: [
        ["disk", 1],
        ["path", 1],
      ],
      facts: [failed, { ...failed, attempt: 5, reason: "path" }],
      total: 2,
    },
    release,
  );
  assert.equal(r.level, "L3");
  assert.equal(r.direct[0].reason, "disk");
  assert.equal(r.direct.length, 1);
  for (const mismatch of [
    { account: false },
    { version: "1.2.3" },
    { exact: false },
    { attempt: null },
    { source: "unknown" },
  ]) {
    const a = attribute({ errors: [["disk", 1]], facts: [{ ...failed, ...mismatch }], total: 1 }, release);
    assert.equal(a.direct.length, 0);
  }
  assert.equal(verifiedRules(null).rules.size, 0);
  assert.ok(validateReadQuery(creationQuery(1, 1000)).includes("facts"));
});
test("the original action is replayed in order, competing mutations and missing telemetry prevent promotion", async () => {
  const events = ["commit", "remove", "read"].map((action, i) => ({
    id: String(i + 1),
    seq: i + 1,
    trace: "test",
    resource: "opaque",
    cause: i === 2 ? "2" : undefined,
    action,
    outcome: i === 2 ? "missing" : "ok",
  }));
  const r = await replayTrace(events);
  assert.equal(r.level, "L4");
  assert.equal(r.factor, "remove");
  for (const patch of [
    { seq: 7 },
    { resource: "different" },
    { trace: "other" },
    { action: "commit" },
    { outcome: "failed" },
    { dropped: 1 },
  ]) {
    const altered = [events[0], { ...events[1], ...patch }, events[2]];
    assert.notEqual((await replayTrace(altered)).level, "L4");
  }
  assert.notEqual((await replayTrace([...events, { ...events[1], action: "commit" }])).level, "L4");
  assert.equal(inspectTrace([events[1], events[2]]).complete, false);
});
test("exact parent/cause links must precede a terminal event and never cross a trace", () => {
  const start = { trace: "x", id: "1", seq: 1, action: "start", outcome: "ok" };
  const end = { trace: "x", id: "2", seq: 2, parent: "1", action: "read", outcome: "failed" };
  assert.equal(inspectTrace([end, start, start]).complete, true);
  for (const key of [{ parent: "2" }, { cause: "3" }, { parent: "missing" }, { seq: 1 }, { trace: "other" }])
    assert.equal(inspectTrace([start, { ...end, ...key }]).complete, false);
});

// A rejected request is different from a dropped diagnostic or a successful retry.
import { desktopEvidence } from "../diagnostics/desktop.mjs";
import { diagnostics } from "../bug-diagnostic.mjs";
const traceId = "e".repeat(32),
  spanId = "f".repeat(16);
const signal = (sequence, phase, extra = {}) => ({
  operation: "operation:observed",
  atMs: 1000 + sequence,
  observationSequence: 9 + sequence,
  causal: { traceId, spanId, name: "ui.action", sequence, phase, ...extra },
});
const started = signal(1, "started"),
  busy = signal(2, "cancelled", { outcome: "busy" });
const envelope = { faults: [started, busy], integrity: { droppedCommands: 0, lastSequence: 11 } };
test("a complete recorded rejection explains a local outcome without identifying the user", async () => {
  const a = desktopEvidence([envelope, envelope], 2000);
  assert.equal(a.level, "L4");
  assert.equal(a.scope, "operation");
  assert.doesNotMatch(JSON.stringify(a), /eeeeeee|fffffff/);
  const result = await diagnostics({ text: "反馈编号 123456789012", at: 2000, scope: "operation" }, async () => ({
    complete: true,
    rows: [
      { ...envelope, sid: "a".repeat(32), emitter: "a".repeat(32), anchor: 2000, owner: "owner", device: "private" },
    ],
  }));
  assert.equal(result.diagnosis.level, "L4");
  assert.equal(result.level, "boundary");
  assert.doesNotMatch(JSON.stringify(result), /eeeeeee|fffffff|private/);
  for (const bad of [
    { faults: [busy] },
    { integrity: { droppedCommands: 1 } },
    { faults: [started, { ...busy, observationSequence: 18 }] },
    { faults: [started, signal(2, "cancelled", { outcome: "duplicate" })] },
    { faults: [started, busy, signal(3, "finished")] },
  ])
    assert.notEqual(desktopEvidence([{ ...envelope, ...bad }], 2000)?.level, "L4");
});
test("a child attempt does not explain a recovered parent", () => {
  const child = { spanId: "a".repeat(16), parentSpanId: spanId, name: "resource.load" };
  const observations = [
    started,
    signal(2, "started", child),
    signal(3, "failed", child),
    signal(4, "finished", { outcome: "success" }),
  ];
  assert.notEqual(desktopEvidence([{ ...envelope, faults: observations }], 2000)?.level, "L4");
});

// Process-wide sequence numbers are not per task. Replay interleaving and reject missing boundaries.
import { workerEvidence } from "../diagnostics/worker.mjs";
const ref = (n) => n.toString(16).padStart(32, "0");
const record = (n, fields = {}) => ({
  msg: "diagnostic.worker",
  schema_version: 2,
  task_ref: ref(6),
  attempt_ref: ref(7),
  event_ref: ref(n),
  stream_ref: ref(9),
  event_sequence: n,
  boundary: "task",
  stage: "dispatch",
  outcome: "started",
  cause_code: "none",
  terminal: false,
  ...fields,
});
test("a worker deadline only proves failure of the recorded operation", () => {
  const begin = record(10),
    other = record(11, { task_ref: ref(8), attempt_ref: ref(10) }),
    transfer = record(12, {
      attempt_ref: ref(12),
      parent_attempt_ref: ref(7),
      resource_ref: ref(18),
      boundary: "resource",
      stage: "put-request",
      outcome: "timeout",
      cause_code: "timeout",
      terminal: true,
    }),
    finish = record(13, { terminal: true, outcome: "returned", context_state: "cancelled" });
  const sample = [finish, other, begin, transfer];
  const result = workerEvidence(sample);
  assert.equal(result.operations[0].level, "L4");
  assert.equal(result.operations[0].scope, "transfer");
  assert.equal(result.operations.length, 1);
  assert.ok(!JSON.stringify(result).includes(ref(18)));
  for (const row of [
    sample.filter((r) => r !== other),
    [begin, other, { ...transfer, parent_attempt_ref: ref(10) }, finish],
    [begin, other, { ...transfer, task_ref: ref(11) }, finish],
    [...sample, { ...transfer, outcome: "error" }],
  ]) {
    assert.ok(!workerEvidence(row).operations.some((e) => e.level === "L4"));
  }
});

import { replayDesktop } from "../diagnostics/desktop.mjs";
import { replayCheckpoints } from "../diagnostics/checkpoints.mjs";
import { analyzeCapture } from "../diagnostics/capture.mjs";
test("an incomplete transport cannot promote a rejection, or join a second renderer", async () => {
  const broken = { ...envelope, faults: [started, busy, { integrity: { failed: 1 } }] };
  assert.notEqual((await replayDesktop([broken], 2000))?.level, "L4");
  const other = { ...busy, causal: { ...busy.causal, contextRef: "b".repeat(64) } };
  assert.notEqual(desktopEvidence([{ ...envelope, faults: [started, other] }], 2000)?.level, "L4");
});
test("only a coherent same-process lease yields the release hypothesis", async () => {
  const facts = ["resource.acquire", "resource.release", "storage.read"].flatMap((name, i) =>
    [1, 2].map((n) => {
      const e = signal(n, n === 1 ? "started" : i === 2 ? "failed" : "finished", {
        name,
        resourceId: ref(91),
        traceId: ref(i + 1),
        spanId: ref(i + 1).slice(-16),
      });
      return {
        ...e,
        observationSequence: 2 * i + n,
        atMs: 2 * i + n,
        ...(i === 2 && n === 2 ? { exception: { kind: "missing_lease" } } : {}),
      };
    }),
  );
  const result = await replayDesktop([{ ...envelope, faults: facts }], 2000);
  assert.equal(result.level, "L3");
  assert.equal(result.experiment.factor, "remove");
  assert.ok(!(await replayDesktop([{ ...envelope, faults: facts.slice(1) }], 2000))?.experiment);
});
test("the original phase, all receiver states and release must match", async () => {
  const checkpoint = {
    nativePrepared: true,
    desktopPrepared: false,
    boxPrepared: false,
    runtimeCaptured: false,
    phase: "await_ack",
    failed: false,
    progressReady: true,
    timeout: true,
  };
  const driver = Object.assign(
    async (active, report) => {
      assert.deepEqual(active, ["desktop", "box"]);
      report({ ...checkpoint, native: { failed: false, progressReady: true } });
      return "await_ack.timeout";
    },
    { version: failed.version, source: "refs/tags/v1.0.0" },
  );
  const f = { ...failed, checkpoint };
  const result = await replayCheckpoints(
    [f, f, { ...f, version: "2.0.0" }, { ...f, checkpoint: { ...checkpoint, runtimeCaptured: true } }],
    driver,
  );
  assert.deepEqual(result, { compared: 3, matched: 2, uniqueAttempts: 1 });
});
test("the offline adapter partitions heartbeat owners, ignores foreign data and exposes no identifiers", async () => {
  const snap = {
    identity: { sessionId: ref(32), appVersion: "1.0.0" },
    recentFaults: [started],
    telemetryIntegrity: envelope.integrity,
  };
  const row = (s) => ({ event_type: "app.process_heartbeat", properties_json: { session: s } });
  const res = await analyzeCapture(
    [
      row(snap),
      row({ ...snap, identity: { ...snap.identity, sessionId: ref(33) }, recentFaults: [busy] }),
      { msg: "do something" },
    ],
    2000,
  );
  assert.ok(!res.desktop.some((x) => x.level === "L4"));
  assert.ok(!JSON.stringify(res).includes(ref(32)));
  assert.equal((await analyzeCapture([row({ ...snap, recentFaults: envelope.faults })], 2000)).desktop[0].level, "L4");
});
import { projectAttempt } from "../diagnostics/desktop.mjs";
test("an exact source guard needs original terminal evidence for the same request to explain a failed operation", () => {
  const observations = ["started", "failed"].map((phase, i) => ({
    trace: traceId,
    span: spanId,
    phase,
    observed: i + 1,
    last: 2,
    seq: i + 1,
    action: "resource.load",
    stamp: 100 + i,
    lost: false,
  }));
  const f = projectAttempt({ ...failed, observations });
  assert.equal(f.chain.level, "L2");
  assert.equal(f.observations, undefined);
  const row = { outcome: "missing-ready", total: 1, facts: [f], status: "failed", devices: 1 };
  assert.equal(attribute(row, release).level, "L4");
  for (const change of [
    { status: "running" },
    { devices: 2 },
    { truncated: true },
    { facts: [failed] },
    { after_failure: true },
    { facts: [projectAttempt({ ...failed, observations: [observations[0]] })] },
  ]) {
    assert.notEqual(attribute({ ...row, ...change }, release).level, "L4");
  }
});
