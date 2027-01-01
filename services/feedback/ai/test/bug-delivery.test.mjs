// A real report or an explicitly selected case must pass the same review and idempotency boundaries.
import test from "node:test";
import assert from "node:assert/strict";
import { develop, enqueue, enabled } from "../bug-delivery.mjs";
import { fixturePlans, proposal, base } from "./review-fixture.mjs";
function fixture() {
  const store = new Map(),
    calls = [];
  const c = {
    repo: "demo/app",
    bugGovernance: {
      mode: "review",
      live: true,
      base: "master",
      since: 10,
      delivery: { reviewer: "owner", since: 20, rule: "repair", include: [41] },
    },
  };
  const issue = { number: 41, state: "open", body: "evidence", title: "bug: save", labels: [], assignees: [] };
  const state = { get: (k) => store.get(k), set: (k, v) => store.set(k, v) };
  const api = {
    get: async (path) =>
      path === "issues/41" ? issue : path === "git/ref/heads/master" ? { object: { sha: base } } : [],
    candidates: async () => [],
  };
  const plans = fixturePlans(c);
  const review = {
    ...proposal,
    ready: true,
    root: "cause",
    evidence: "file",
    test: "case",
    next: "fix",
    gap: "",
    emergency: false,
  };
  const investigate = async (_c, _issue, _related, a) => {
    calls.push(a ? "patch" : "diagnose");
    return a ? { number: 72, draft: true, state: "open" } : review;
  };
  const rows = [{ number: 41, historical: true }];
  const run = async () => develop({ c, plans, state, api, rows, number: 41, investigate });
  return { c, plans, state, api, issue, review, rows, calls, run };
}
test("old backlog, drafts, duplicate reports, closed or already repaired issues stay out", async () => {
  const { c, state, rows } = fixture(),
    ids = [];
  const input = {
    c,
    state,
    rows: [
      ...rows,
      { number: 42, created: true },
      { number: 43, created: true },
      { number: 44 },
      { number: 45, closed: true, created: true },
      { number: 46, pr: { number: 8 }, created: true },
    ],
    events: [42, 43, 44, 45, 46].map((issue) => ({
      issue,
      at: issue === 42 ? 19 : 21,
      bug: true,
      decision: issue === 44 ? "duplicate" : "created",
    })),
    dispatch: async (_, n) => ids.push(n),
  };
  await enqueue(input);
  await enqueue(input);
  assert.deepEqual(ids, [41, 43]);
  c.bugGovernance.confirmation = { preview: true };
  assert.ok(!enabled(c));
});
test("diagnosis stops until the owner accepts the exact plan and replays cannot produce another draft", async () => {
  const { run, calls, plans } = fixture();
  const first = await run();
  assert.equal(first.stage, "proposed");
  assert.equal((await run()).stage, "proposed");
  assert.deepEqual(calls, ["diagnose"]);
  assert.throws(() => plans.answer(first.plan, "other", "approve", ""));
  plans.answer(first.plan, "owner", "approve", "");
  assert.throws(() => plans.answer(first.plan, "owner", "approve", ""));
  assert.equal((await run()).pr, 72);
  assert.equal((await run()).pr, 72);
  assert.deepEqual(calls, ["diagnose", "patch"]);
});
test("unconfirmed diagnosis and manual cases stop without writes", async () => {
  const a = fixture();
  a.review.ready = false;
  assert.equal((await a.run()).stage, "proposed");
  assert.deepEqual(a.calls, ["diagnose"]);
  for (const edit of [
    { state: "closed" },
    { labels: [{ name: "agent:needs-human" }] },
    { pull_request: {} },
    { assignees: [{ login: "else" }] },
  ]) {
    const b = fixture();
    Object.assign(b.issue, edit);
    await b.run();
    assert.equal(b.calls.length, 0);
  }
});
test("reconcile existing PR and never push after ambiguous delivery", async () => {
  const a = fixture();
  a.api.get = async (path) => (path === "issues/41" ? a.issue : [{ number: 90 }]);
  assert.equal((await a.run()).pr, 90);
  assert.equal(a.calls.length, 0);
  const b = fixture();
  b.state.set("delivery:41", { stage: "publishing", sha: "1".repeat(40) });
  assert.equal((await b.run()).stage, "publishing");
  assert.equal(b.calls.length, 0);
});
test("only an exact verified remote head may finish publication after a lost reply", async () => {
  const a = fixture(),
    proof = {
      stage: "publishing",
      base: "2".repeat(40),
      sha: "1".repeat(40),
      specs: ["tests/feature.test.ts"],
      green: true,
      red: true,
      analysis: a.review,
    };
  const { digest } = await import("../governance.mjs");
  proof.revision = digest([a.issue.title, a.issue.body]);
  const { plan } = await a.run();
  a.plans.answer(plan, "owner", "approve", "");
  a.plans.claim(plan, a.c.repo, 41, proof.revision, base);
  proof.plan = plan;
  proof.base = base;
  proof.analysis = a.plans.get(plan).analysis;
  a.state.set("delivery:41", proof);
  let head = "3".repeat(40);
  a.api.get = async (path) =>
    path === "issues/41" ? a.issue : path.startsWith("git/ref/") ? { object: { sha: head } } : [];
  let published = 0;
  const run = () =>
    develop({
      ...a,
      events: [],
      number: 41,
      investigate: async () => assert.fail(),
      publish: async () => {
        published++;
        return { number: 13, draft: true, state: "open" };
      },
    });
  assert.equal((await run()).stage, "publishing");
  assert.equal(published, 0);
  head = proof.sha;
  assert.equal((await run()).pr, 13);
  assert.equal((await run()).pr, 13);
  assert.equal(published, 1);
});
test("a failed check is visible, and the same queue delivery cannot spin on failing work", async () => {
  const a = fixture();
  const run = () =>
    develop({
      ...a,
      events: [],
      number: 41,
      investigate: async () => {
        throw Error("unsupported_diff");
      },
    });
  await assert.rejects(run(), /unsupported_diff/);
  assert.equal(a.state.get("delivery:41").stage, "failed");
  await assert.rejects(run(), /unsupported_diff/);
  assert.equal((await run()).stage, "blocked");
});

test("tracking reports blocked verification without hiding merged or reviewed work", async () => {
  const { deliveryStage } = await import("../bug-delivery.mjs");
  const blocked = { stage: "blocked", reason: "insufficient_evidence" };
  assert.match(deliveryStage({ stage: "待排查" }, blocked), /证据/);
  for (const patch of [{ closed: true }, { commit: "head" }, { pr: { number: 42 } }, { release: "1.2" }])
    assert.equal(deliveryStage({ stage: "original", ...patch }, blocked), "original");
});

test("development events round trip only through the dedicated source and matching repo", async () => {
  const { dispatchDevelopment } = await import("../bug-events.mjs");
  const { requestedCases } = await import("../bug-delivery.mjs");
  const { c } = fixture();
  c.hubUrl = "http://127.0.0.1:1";
  c.sourceToken = "test";
  c.bugGovernance.eventSource = "dedicated";
  const messages = [];
  const post = async (_, options) => {
    messages.push({ ...JSON.parse(options.body), source: "dedicated" });
    return Response.json({ event: 2, routed: ["repair"] });
  };
  for (const i of [0, 0, 1]) await dispatchDevelopment(c, 41, i, "new", post);
  assert.equal(messages[0].id, messages[1].id);
  assert.notEqual(messages[0].id, messages[2].id);
  assert.deepEqual(requestedCases(c, messages), [41]);
  for (const patch of [
    { type: "bug.changed" },
    { source: "guest" },
    { subject: "bugs:demo/wrong#41" },
    { detail: '{"number":1}' },
  ])
    assert.throws(() => requestedCases(c, [{ ...messages[0], ...patch }]), /invalid_delivery_scope/);
});
test("verifier metadata stays outside both the patch and temporary files", async () => {
  const { testEnvironment } = await import("../bug-repair.mjs");
  const { mkdtempSync, rmSync, mkdirSync, writeFileSync, readdirSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const root = mkdtempSync(join(tmpdir(), "bug-verification-"));
  try {
    const checkout = join(root, "tree");
    mkdirSync(checkout);
    const env = testEnvironment(checkout, "trusted");
    assert.equal(env.PATH, "trusted");
    assert.notEqual(env.HOME, env.TMPDIR);
    mkdirSync(join(env.HOME, ".codex"));
    writeFileSync(join(env.TMPDIR, "probe"), "data");
    assert.deepEqual(readdirSync(checkout), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
test("the draft reports executed regression proof without repeating an obsolete test plan", async () => {
  const { draftBody } = await import("../bug-repair.mjs");
  const a = { root: "view", evidence: "file", test: "未编写、未运行", next: "实机待核" };
  const proof = { base: "a".repeat(40), sha: "b".repeat(40), specs: ["tests/example.test.ts"], red: true, green: true };
  const body = draftBody(41, a, proof);
  assert.ok(
    body.includes(proof.specs[0]) && body.includes("Refs #41") && body.includes(a.next) && !body.includes(a.test),
  );
  assert.throws(() => draftBody(41, a, { ...proof, green: false }), /unverified_fix/);
});

test("a changed issue, stale branch or forged publishing record cannot reuse an approval", async () => {
  const a = fixture(),
    p = await a.run();
  a.plans.answer(p.plan, "owner", "approve", "");
  a.issue.body = "edited";
  await a.run();
  assert.ok(!a.calls.includes("patch"));
  assert.throws(() => a.plans.claim(p.plan, a.c.repo, 41, p.revision, "e".repeat(40)));
  const b = fixture();
  b.state.set("delivery:41", {
    stage: "publishing",
    revision: p.revision,
    red: true,
    green: true,
    sha: base,
    analysis: a.review,
    specs: ["x"],
  });
  let wrote = false;
  await develop({
    ...b,
    number: 41,
    events: [],
    publish: () => {
      wrote = true;
    },
  });
  assert.equal(wrote, false);
});
test("return creates a new review while pause, query and decline never spend repair tokens", async () => {
  for (const choice of ["revise", "hold", "ask", "decline"]) {
    const a = fixture(),
      p = await a.run();
    a.plans.answer(p.plan, "owner", choice, "核对触发条件");
    const next = await a.run();
    assert.deepEqual(a.calls, choice === "revise" ? ["diagnose", "diagnose"] : ["diagnose"]);
    if (choice === "revise") {
      assert.notEqual(p.plan, next.plan);
      assert.throws(() => a.plans.answer(p.plan, "owner", "approve", ""));
    }
  }
});
test("unproven and emergency cases show evidence without offering repair", async () => {
  for (const patch of [{ gap: "缺少系统版本" }, { emergency: true }, { ready: false }]) {
    const a = fixture();
    Object.assign(a.review, patch);
    const p = await a.run();
    assert.ok(p.plan);
    assert.throws(() => a.plans.answer(p.plan, "owner", "approve", ""));
  }
});
test("a newer default branch requires a fresh proposal, not a patch on an unreviewed commit", async () => {
  const a = fixture(),
    p = await a.run();
  a.plans.answer(p.plan, "owner", "approve", "");
  const get = a.api.get;
  a.api.get = (path) => (path === "git/ref/heads/master" ? { object: { sha: "8".repeat(40) } } : get(path));
  a.review.base = "8".repeat(40);
  const next = await a.run();
  assert.equal(next.stage, "proposed");
  assert.notEqual(next.plan, p.plan);
  assert.deepEqual(a.calls, ["diagnose", "diagnose"]);
});
test("fresh case evidence wakes only unresolved proposals once and never bypasses human holds", async () => {
  const a = fixture();
  a.review.ready = false;
  const event = { issue: 41, kind: "followup", decision: "duplicate", at: Date.now() + 3000, key: "new", bug: true };
  const p = await a.run(),
    sent = [];
  const input = {
    ...a,
    number: 41,
    events: [event],
    dispatch: async (...args) => sent.push(args),
    investigate: async (_c, _i, _r, review) => {
      assert.equal(review, null);
      return a.review;
    },
  };
  await enqueue(input);
  assert.equal(sent.length, 1);
  const updated = await develop(input);
  assert.notEqual(updated.plan, p.plan);
  await enqueue(input);
  assert.equal(sent.length, 1);
  a.plans.answer(updated.plan, "owner", "hold", "hold");
  input.events.push({ ...event, key: "later", at: event.at + 1 });
  await enqueue(input);
  assert.equal(sent.length, 1);
});
