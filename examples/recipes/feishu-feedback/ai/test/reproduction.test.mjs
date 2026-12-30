// A coincidental recovery, one unstable run or a second independent cause must not prove causality.
import test from "node:test";
import assert from "node:assert/strict";
import { isolate } from "../diagnostics/isolate.mjs";
import { summarizeCreation, creationQuery } from "../diagnostics/creation.mjs";
import { validateReadQuery } from "../production-data.mjs";

test("fixed controls, removal and restoration including alternative explanations", async () => {
  const run = (execute) => isolate(["left", "right"], execute);
  assert.equal((await run((active) => (active.includes("right") ? "broken" : "ok"))).factor, "right");
  for (const fn of [
    (a) => (a.length ? "broken" : "ok"),
    (a) => (a.length === 2 ? "broken" : "ok"),
    () => "broken",
    () => "ok",
    () => null,
    () => {
      throw Error("unexpected");
    },
  ])
    assert.equal((await run(fn)).factor, undefined);
  let n = 0;
  assert.equal((await run((a) => (a.length && ++n % 2 ? "broken" : "ok"))).state, "unstable");
});
test("creation evidence never infers recovery from cloud publication and keeps incomplete reads separate", () => {
  const r = {
    channel: "desktop",
    published: true,
    status: "completed",
    errors: [
      ["body", 2],
      ["ack", 1],
    ],
    ready: false,
    after_failure: false,
    linked: 2,
  };
  assert.equal(summarizeCreation(r).outcome, "missing-ready");
  assert.equal(summarizeCreation({ ...r, ready: true }).outcome, "later-failure");
  assert.equal(summarizeCreation({ ...r, ready: true, after_failure: true }).outcome, "ready-after-error");
  assert.equal(summarizeCreation({ ...r, channel: "web", status: "running" }).outcome, "status-conflict");
  assert.throws(() => creationQuery("abc", 1));
  assert.ok(validateReadQuery(creationQuery(1000, 2000)).includes("runtimePreparation,requestId"));
});

// A corrupt baseline or environment mismatch cannot be reported as a product regression.
import { enroll, compareFrames } from "../diagnostics/visual.mjs";
import { replayCreation } from "../diagnostics/runtime.mjs";
test("stable multi-frame baselines bind the entire environment and frame contents", () => {
  const contract = {
    comparableContext: (a, b) => a.os === b.os,
    imageContent: () => ({ status: "PASS" }),
    comparePixels: (a, b) => ({ status: a.data.equals(b.data) ? "PASS" : "FAIL" }),
  };
  const frame = (n) => ({ width: 1, height: 1, channels: 3, data: Buffer.from([n, 0, 0]) });
  const seq = { context: { os: "mac" }, frames: [frame(1), frame(2)] };
  const changed = { ...seq, frames: [frame(1), frame(3)] };
  assert.throws(() => enroll(contract, seq, changed));
  const baseline = enroll(contract, seq, seq);
  assert.equal(compareFrames(contract, baseline, seq).status, "ok");
  assert.equal(compareFrames(contract, baseline, changed).status, "changed");
  assert.equal(compareFrames(contract, baseline, { ...seq, context: { os: "windows" } }).status, "incomparable");
  baseline.frames[0].data.fill(0);
  assert.equal(compareFrames(contract, baseline, changed).status, "incomparable");
});
test("unobserved causes never become incident facts after reproducing a matching mechanism", async () => {
  const r = await replayCreation(["ack", "other"], async (active) =>
    active.includes("desktop") ? "await_ack.timeout" : "ok",
  );
  assert.equal(r.ack.state, "isolated");
  assert.equal(r.ack.scope, "mechanism");
  assert.equal(r.other, undefined);
});

// Exercise real storage semantics without writing user files or talking to a production backend.
import { probe, verifyMechanisms } from "../diagnostics/probes.mjs";
import { tmpdir } from "node:os";
test("isolates native filesystem, broken delivery and SQLite failures from an independent control", async () => {
  for (const [key, driver] of Object.entries(probe)) {
    const r = await isolate([key, "variation"], (a) => driver(a, tmpdir()));
    assert.equal(r.factor, key, key);
  }
  const observed = await verifyMechanisms(
    [{ linked: 1, errors: [["path", 2]] }],
    async (a) => (a.includes("renderer") ? "await_ack.failed" : "ok"),
    tmpdir(),
  );
  assert.deepEqual(Object.keys(observed).sort(), ["native", "path"]);
});

// A blind run must commit labels before the first observation and score the frozen predictions.
import { blind } from "../diagnostics/blind.mjs";
test("blind controls reject zero and multiple faults without disclosing switch labels", async () => {
  const seen = [];
  const run = await blind(
    [
      { family: "file", faults: ["a"] },
      { family: "file", faults: ["a", "b"] },
      { family: "file", faults: [] },
    ],
    { file: { factors: ["a", "b", "c"], execute: (a) => (a.length ? "broken" : "ok") } },
    (k, v) => seen.push([k, structuredClone(v)]),
  );
  assert.deepEqual(
    seen.map((x) => x[0]),
    ["commitment", "predictions", "reveal"],
  );
  assert.equal(run.filter((r) => r.correct).length, 3);
  assert.equal(run.filter((r) => r.factor).length, 1);
  assert.ok(seen[1][1].every((p) => p.trials.every((t) => t.active.every((x) => x.length > 4))));
});

// Visual diagnosis must decline a mutated or unpinned reference even when the pixels look similar.
import { visualDriver } from "../diagnostics/visual.mjs";
test("a paired frame driver fails closed when the reference is replaced", async () => {
  const contract = {
    comparableContext: () => true,
    imageContent: () => ({ status: "PASS" }),
    comparePixels: () => ({ status: "PASS" }),
  };
  const sample = { context: {}, frames: [{ width: 1, height: 1, channels: 3, data: Buffer.from([1, 1, 1]) }] };
  await assert.rejects(() => visualDriver(contract, async () => sample, "wrong-digest"));
});

// The acceptance runner must reject a partial scan and never promote replay coverage to verified incident causes.
import { audit } from "../diagnostics/audit.mjs";
test("partial scans and conflicting cloud state fail closed", async () => {
  const query = async () => ({ rows: [], complete: false });
  await assert.rejects(() => audit({ start: 1, end: 2, query }));
  const r = await audit({
    start: 1,
    end: 2,
    query: async () => ({
      complete: true,
      rows: [{ channel: "web", errors: [], published: true, registered: true, status: "running" }],
    }),
  });
  assert.equal(r.sessions[0].outcome, "status-conflict");
  assert.equal(r.sessions[0].verification, "insufficient");
});

// Feedback text cannot select an arbitrary module, Git ref or shell fragment for historical replay.
import { revisionPlugin } from "../diagnostics/revision.mjs";
test("historical substitutions require a full commit and safe source paths", () => {
  for (const [ref, file] of [
    ["HEAD", "src/x.ts"],
    ["a".repeat(40), "src/../config.ts"],
    ["a".repeat(40), "scripts/root.ts"],
  ]) {
    assert.throws(() => revisionPlugin("/unused", ref, { one: file }), /invalid revision/);
  }
});

// A historical observation can cite only independent, locally produced replay evidence.
import { referenceFor } from "../diagnostics/audit.mjs";
test("the investigator can reuse a dated probe with matching version without leaking guesses or report contents", () => {
  const r = {
    revision: "a".repeat(40),
    versions: ["0.1.1"],
    trials: {
      ack: {
        state: "isolated",
        scope: "mechanism",
        factor: "desktop",
        trials: [{ active: [], signature: "ok" }],
        secret: "not for display",
      },
    },
  };
  assert.match(referenceFor(r, "ack", "0.1.1"), /机制/);
  assert.equal(referenceFor(r, "ack", "0.1.2"), undefined);
  assert.equal(referenceFor(r, "unknown", "0.1.1"), undefined);
  assert.doesNotMatch(referenceFor(r, "ack", "0.1.1"), /secret|猜测|not for display/);
});

// An unrelated changed frame or a failing control is not evidence for the reported symptom.
import { verifyVisual } from "../diagnostics/visual.mjs";
test("historical playback checks the same visible failure and the same geometry against a pinned control", async () => {
  const contract = {
    comparableContext: () => true,
    imageContent: () => ({ status: "PASS" }),
    comparePixels: (a, b) => ({ status: a.data.equals(b.data) ? "PASS" : "FAIL" }),
  };
  const capture = async (active) => ({
    context: {},
    frames: [{ width: 1, height: 1, channels: 3, data: Buffer.from([active.includes("layout") ? 20 : 0, 1, 1]) }],
    defect: active.includes("layout") ? "clipped" : "ok",
  });
  const { digest } = enroll(contract, await capture([]), await capture([]));
  const result = await verifyVisual(contract, ["layout", "other"], capture, digest);
  assert.equal(result.factor, "layout");
  const missing = await verifyVisual(
    contract,
    ["layout", "other"],
    async (a) => ({ ...(await capture(a)), defect: "ok" }),
    digest,
  );
  assert.equal(missing.state, "unavailable");
});

// A published pet can still carry stale progress. Retries must not inflate the completed view count.
test("reports a stale projection only against a complete set of successful distinct views", () => {
  const row = {
    channel: "web",
    published: true,
    status: "completed",
    errors: [],
    expected_views: 11,
    reported_views: 8,
    successful_views: 11,
  };
  assert.equal(summarizeCreation(row).outcome, "status-conflict");
  assert.equal(summarizeCreation({ ...row, successful_views: 10 }).outcome, "published");
  assert.equal(summarizeCreation({ ...row, reported_views: 11 }).outcome, "published");
});
