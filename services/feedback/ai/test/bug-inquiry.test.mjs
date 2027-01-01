// An inconclusive first report must not strand a case or grant the model write access.
import test from "node:test";
import assert from "node:assert/strict";
import { inquire, runtimeEvidence, journeyEvidence } from "../bug-inquiry.mjs";
import { proposal } from "./review-fixture.mjs";
const first = {
  ...proposal,
  ready: false,
  root: "",
  obstacle: "telemetry",
  related: [],
  impact: 3,
  queries: ["process", "process"],
};
const identity = {
  creation: "onboarding:123456789",
  sid: "native-session-1234",
  owner: "test-owner",
  at: 1800000000000,
  failure: 1799999981000,
};
test("follows evidence, distinguishes another attempt and counts all usage", async () => {
  const reads = [];
  const r = await inquire({
    available: ["process", "handoff"],
    read: async (k) => {
      reads.push(k);
      return [{ stage: k }];
    },
    run: ({ round, findings, previous }) => {
      if (round === 1) return { answer: first, tokens: 17 };
      assert.equal(previous.obstacle, "telemetry");
      assert.equal(findings.process[0].stage, "process");
      return {
        answer:
          round === 2 ? { ...first, queries: ["handoff"] } : { ...first, queries: [], root: "confirmed", ready: true },
        tokens: 11,
      };
    },
  });
  assert.deepEqual(reads, ["process", "handoff"]);
  assert.equal(r.answer.ready, true);
  assert.equal(r.tokens, 39);
  assert.equal(r.trace.stop, "resolved");
});
test("a repeat without additional leads reaches a finite, non-approvable stop", async () => {
  let n = 0;
  const r = await inquire({
    available: [],
    run: () => {
      n++;
      return { answer: { ...first, queries: [] }, tokens: null };
    },
  });
  assert.equal(n, 2);
  assert.equal(r.trace.stop, "exhausted");
  assert.equal(r.answer.ready, false);
  assert.equal(r.tokens, null);
});
test("no second turn on resolved evidence and no fallthrough on revoked access", async () => {
  const x = await inquire({
    available: [],
    run: () => ({ answer: { ...first, ready: true, root: "confirmed", queries: [] }, tokens: 3 }),
  });
  assert.equal(x.trace.rounds, 1);
  await assert.rejects(
    inquire({
      available: ["process"],
      read: () => {
        throw Error("access_denied");
      },
      run: () => ({ answer: first }),
    }),
    /access_denied/,
  );
});
test("binds reads to the case, never interpolates model data and refuses truncated evidence", async () => {
  let calls = 0;
  const query = async (sql) => {
    calls++;
    assert.match(sql, /user_id/);
    assert.match(sql, /device_id/);
    assert.match(sql, /session_id/);
    return { complete: false, rows: [{ private: "bad" }] };
  };
  for (const k of ["process", "handoff"]) await assert.rejects(runtimeEvidence(identity, k, query), /incomplete/);
  for (const args of [
    [identity, "sql"],
    [{ ...identity, creation: "' OR true" }, "process"],
  ])
    await assert.rejects(runtimeEvidence(...args, query), /scope/);
  assert.equal(calls, 2);
});
test("PostHog returns only allowlisted events from the original account and native session", async () => {
  const rows = await journeyEvidence(identity, async (sql) => {
    assert.match(sql, /distinct_id=/);
    assert.match(sql, /properties\.\$session_id/);
    return {
      results: [
        [identity.failure, "onboarding_error", "dev"],
        [identity.failure, "private", "prod"],
        [1, "onboarding_error", "prod"],
      ],
    };
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].event, "onboarding_error");
});
test("a model timeout on follow-up retains the earlier evidence but cannot authorize it", async () => {
  const r = await inquire({
    available: ["process"],
    read: async () => [],
    run: ({ round }) => {
      if (round === 1) return { answer: { ...first, ready: true, root: "candidate" }, tokens: 8 };
      throw Object.assign(Error("model timeout"), { code: "ETIMEDOUT" });
    },
  });
  assert.equal(r.answer.ready, false);
  assert.equal(r.trace.stop, "interrupted");
  assert.equal(r.tokens, null);
});
test("an elapsed budget cannot be confused with exhausting the evidence", async () => {
  let t = 0;
  const r = await inquire({
    available: ["process"],
    now: () => t,
    run: () => {
      t += 1120000;
      return { answer: first, tokens: 11 };
    },
    read: async () => [],
  });
  assert.equal(r.trace.stop, "budget");
  assert.equal(r.trace.rounds, 1);
});
test("missing data and a failed query are distinct from a negative finding", async () => {
  const r = await inquire({
    available: ["process", "journey"],
    read: async (k) => {
      if (k === "process") throw Error("offline");
      return [];
    },
    run: ({ round }) => ({ answer: { ...first, queries: [] }, tokens: round }),
  });
  assert.equal(r.trace.stop, "unavailable");
  assert.deepEqual(
    r.trace.reads.map((r) => r.count),
    [null, 0],
  );
});
test("initial guesses cannot skip corroboration from the matched incident", async () => {
  const r = await inquire({
    available: ["handoff", "process"],
    read: async () => [],
    run: ({ round }) => ({
      answer: { ...first, queries: [], ready: true, root: round === 1 ? "hypothesis" : "checked" },
      tokens: 1,
    }),
  });
  assert.equal(r.trace.rounds, 2);
  assert.equal(r.answer.root, "checked");
});
