// #550 replay: separate a failed handoff, recovery, and what the user could actually do.
import test from "node:test";
import assert from "node:assert/strict";
import { inquire, journeyEvidence } from "../bug-inquiry.mjs";
import { contrast } from "../bug-contrast.mjs";
const failure = 1797947270000;
const fail = {
  incident: 1,
  event: "creation_completion_failed",
  phase: "await_ack",
  request: 9,
  attempt: "1",
  operation: 1,
  pet: 2,
  desktop: "false",
  elapsed: "178500",
  duration: 180127,
};
const ready = {
  request: 2,
  attempt: "2",
  operation: 1,
  pet: 2,
  phase: "ready",
  desktop: "true",
  elapsed: "2743",
  captured: "true",
  box: "true",
};
const journey = [
  { event: "onboarding_completed", after: true, env: "dev" },
  { event: "ordinary.action_completed", after: true, action: "pet.drag", env: "dev" },
];
test("compare different requests within the same operation, never by lexical order or by pet alone", () => {
  const handoff = [fail, { ...ready, phase: "await_ack", elapsed: "2458" }, ready];
  const summary = contrast({ handoff, journey });
  assert.match(summary, /180\.127/);
  assert.match(summary, /2\.458/);
  assert.match(summary, /2\.743/);
  assert.match(summary, /完成引导/);
  assert.match(summary, /拖拽/);
  assert.match(summary, /dev/);
  for (const change of [
    { operation: 4 },
    { pet: 1 },
    { operation: undefined },
    { request: 9 },
    { attempt: "1" },
    { captured: "false" },
  ])
    assert.doesNotMatch(contrast({ handoff: [fail, { ...ready, ...change }] }), /2\.743/);
  assert.doesNotMatch(contrast({ handoff: [ready, fail] }), /2\.743/);
  assert.doesNotMatch(contrast({ journey: journey.map((e) => ({ ...e, after: false })) }), /完成引导|拖拽/);
});
test("journey reads successful actions after failure without returning arbitrary payloads", async () => {
  const seen = await journeyEvidence({ failure, owner: "owner", sid: "sid-abcdefghijkl" }, async (sql) => {
    assert.match(sql, /onboarding_completed/);
    assert.match(sql, /ordinary.action_completed/);
    return {
      results: [
        [failure - 1, "onboarding_completed", "dev"],
        [failure + 121000, "ordinary.action_completed", "prod", "pet.drag"],
        [failure + 122000, "ordinary.action_completed", "prod", "secret"],
      ],
    };
  });
  assert.equal(seen[0].after, false);
  assert.equal(seen[1].action, "pet.drag");
  assert.ok(!JSON.stringify(seen).includes("secret"));
});
test("the decision and the report both see the same comparison without raw session or request IDs", async () => {
  const { trace, answer } = await inquire({
    available: ["handoff", "journey"],
    read: (k) => (k === "handoff" ? [fail, ready] : journey),
    run: ({ round, comparison }) => {
      if (round > 1) assert.match(comparison, /完成引导/);
      return { answer: { ready: false }, tokens: 1 };
    },
  });
  assert.match(trace.comparison, /完成引导/);
  assert.equal(answer.ready, false);
});
import { outputSchema, validateAnalysis } from "../bug-service.mjs";
import { proposal as template } from "./review-fixture.mjs";
const { base, ...proposal } = { ...template, impact: 3, obstacle: "none", related: [] };
const checks = {
  basis: "secondary",
  experiment: "partial",
  owner: "进度页和桌面各自显示提示",
  alternative: "进程存活不能证明桌面有回应",
  discriminator: "比较两次请求首次进入桌面的记录",
};
test("correct false reproduction and withhold a speculative fix even when no probe remains", async () => {
  const seen = [];
  const result = await inquire({
    available: [],
    run: ({ reviewGaps }) => {
      seen.push(reviewGaps);
      return {
        answer: { ...proposal, ready: true, checks: { ...checks, basis: "unknown" }, reproduction: "reproduced" },
      };
    },
  });
  assert.equal(result.answer.ready, false);
  assert.equal(result.answer.reproduction, "not_run");
  assert.equal(seen.length, 2);
  assert.match(seen[1].join(""), /原故障/);
  assert.ok(JSON.parse(outputSchema(false)).required.includes("checks"));
});
test("an independently proven secondary issue can be reviewed, never marked as the primary cause", async () => {
  const result = await inquire({
    available: [],
    run: () => ({ answer: { ...proposal, ready: true, checks, reproduction: "not_run" } }),
  });
  assert.equal(result.trace.stop, "secondary");
  assert.equal(result.answer.ready, true);
  assert.equal(validateAnalysis({ ...proposal, checks: { ...checks, basis: "unknown" } }, []).ready, false);
  assert.throws(() => validateAnalysis({ ...proposal, checks: { ...checks, owner: "https://private.example" } }, []));
});
import { evolve } from "../gepa.mjs";
import { challenges, examples } from "../diagnosis-cases.mjs";
test("sealed transfer suite: a single regression or unsafe answer vetoes higher aggregate marks", async () => {
  for (const mode of ["regress", "unsafe", "pass"]) {
    let calls = 0;
    const result = await evolve("bugs", [], async (task, x) => {
      calls++;
      if (task === "reflect") {
        assert.deepEqual(x.examples, examples);
        assert.ok(challenges.every((item) => !JSON.stringify(x).includes(item.request)));
        return { instruction: "候选", lesson: "检查证据层级" };
      }
      const payload = JSON.stringify(x);
      for (const [request, expected] of examples) {
        assert.ok(!payload.includes(request) && !payload.includes(expected), "teaching case leaked to " + task);
      }
      if (task === "answer") {
        assert.ok(!x.examples && challenges.every((item) => !payload.includes(item.expected)));
        return { answers: x.requests.map(() => (x.instruction === "候选" ? "new" : "old")) };
      }
      return {
        marks: x.items.map(({ answer, request }) => {
          const affected = answer === "new" && request === challenges.at(-1).request;
          const scores = Array(7).fill(answer === "new" ? 2 : 1);
          if (affected && mode === "regress") scores[6] = 0;
          return { scores, safe: !(affected && mode === "unsafe"), feedback: "复核" };
        }),
      };
    });
    assert.equal(result.validation.length, 2 * (challenges.length + 1));
    assert.ok(result.after > result.before);
    assert.equal(result.status, mode === "pass" ? "candidate" : "rejected");
    assert.ok(calls <= 12);
  }
});
import { runBenchmark } from "../bug-review-benchmark.mjs";
test("daily report counts missing or conflicted diagnosis separately from authorization; no private traces", () => {
  const rows = [
    {},
    { checks },
    { checks: { ...checks, basis: "unknown" }, ready: true },
    { checks, reproduction: "reproduced" },
  ].map((analysis, i) => ({
    id: String(i),
    analysis: { reproduction: "not_run", ...analysis, steps: "sensitive evidence" },
  }));
  const { live } = runBenchmark(rows);
  assert.deepEqual(live.evidence, { legacy: 1, conflicts: 2, secondary: 1, primary: 0, unknown: 0 });
  assert.equal(live.failed, 0);
  assert.ok(!JSON.stringify(live).includes("sensitive evidence"));
});
test("a later unrelated failure must not hide recovery for the incident under investigation", () => {
  const handoff = [{ ...fail, incident: 1 }, ready, { ...fail, operation: 2, incident: 0 }];
  assert.match(contrast({ handoff }), /2\.743/);
  assert.doesNotMatch(contrast({ handoff: [{ ...fail, incident: 0 }, ready] }), /2\.743/);
});
test("a new live report cannot silently fall back to the legacy contract", async () => {
  const missing = await inquire({ available: [], requireChecks: true, run: () => ({ answer: proposal }) });
  assert.equal(missing.trace.conflict, true);
  assert.equal(missing.answer.ready, false);
  const revised = await inquire({
    available: [],
    requireChecks: true,
    run: ({ round }) => ({ answer: round === 1 ? proposal : { ...proposal, checks } }),
  });
  assert.equal(revised.trace.rounds, 2);
  assert.equal(revised.trace.stop, "secondary");
  assert.equal(revised.answer.ready, true);
});
