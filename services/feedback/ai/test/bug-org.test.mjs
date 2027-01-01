// Identical issue numbers in separate repositories must not collide, trigger the wrong repair or leak notices.
import test from "node:test";
import assert from "node:assert/strict";
import { repoConfig, repoState, splitRequests, verifyRepository } from "../bug-repositories.mjs";
import { relevant } from "../bug-events.mjs";
import { progressNotices } from "../bug-progress.mjs";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
const c = {
  repo: "acme/client",
  issueRoutes: { backend: "acme/server" },
  bugGovernance: {
    base: "master",
    source: "/trusted",
    delivery: { include: [7] },
    repositories: {
      "acme/client": { id: 1, owner: 13, base: "master" },
      "acme/server": { id: 2, owner: 13, base: "main" },
    },
    notifySince: 100,
  },
};
test("repository-scoped configuration, history and state fail closed on unknown or transferred projects", () => {
  const server = repoConfig(c, "acme/server");
  assert.equal(server.bugGovernance.base, "main");
  assert.equal(server.bugGovernance.source, undefined);
  assert.deepEqual(server.bugGovernance.delivery.include, []);
  const state = new Map([["delivery:7", { stage: "draft" }]]);
  assert.equal(repoState(c, state).get("delivery:7").stage, "draft");
  assert.equal(repoState(server, state).get("delivery:7"), undefined);
  assert.throws(() => repoConfig(c, "bad/repo"));
  assert.throws(() =>
    verifyRepository(server, {
      id: 1,
      owner: { id: 13 },
      full_name: "acme/server",
      default_branch: "main",
      has_issues: true,
    }),
  );
  const ev = { source: "bugs", type: "bug.develop", subject: "bugs:acme/server#7", detail: '{"number":7}' };
  assert.deepEqual(
    [...splitRequests(c, [ev])].map(([repo]) => repo),
    ["acme/server"],
  );
  assert.throws(() => splitRequests(c, [{ ...ev, subject: "bugs:bad/repo#7" }]));
  assert.equal(relevant({ issues: [7] }, [{ number: 7, repo: "acme/client" }], "acme/server"), false);
});
test("only current drafts and fresh lifecycle changes are visible, with per-repo and per-stage receipts", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "progress-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const row = {
    priority: "P2",
    number: 7,
    title: "界面白屏",
    stage: "PR #3 草稿",
    owner: "dev",
    updatedAt: "2027-01-01T00:00:00Z",
    records: 1,
    count: 1,
    pr: {
      number: 3,
      isDraft: true,
      linked: true,
      state: "OPEN",
      headRefName: "bug-feedback/7",
      headRefOid: "f".repeat(40),
    },
  };
  const input = [
    { ...row, repo: "acme/client" },
    { ...row, repo: "acme/server" },
  ];
  const cards = progressNotices({ ...c, stateDir: dir }, input, () => false);
  assert.equal(cards.length, 2);
  assert.notEqual(cards[0].key, cards[1].key);
  assert.match(cards[1].title, /acme\/server/);
  assert.equal(progressNotices({ ...c, stateDir: dir }, input, (k) => cards.some((v) => v.key === k)).length, 0);
  assert.equal(
    progressNotices({ ...c, stateDir: dir }, [{ ...row, pr: null, historical: true }], () => false).length,
    0,
  );
});

test("regression checks are chosen by changed files, never by user shell text", async () => {
  const { checks, failedAssertion } = await import("../bug-tests.mjs");
  for (const [p, exe] of [
    ["api/foo_test.go", "go"],
    ["tests/test_save.py", "python3"],
    ["tests/parser.rs", "cargo"],
    ["tests/widget.test.tsx", "/node/node"],
    ["tests/fail.test.mjs", process.execPath],
    ["test/foo_test.rb", "ruby"],
    ["Tests/CatTests/StateTests.swift", "swift"],
  ]) {
    const [v] = checks(["src/main.ts", p], "/node");
    assert.equal(v.command[0], exe);
  }
  for (const p of [
    "../x.test.mjs",
    ".github/test.py",
    "tests/z;rm.test.ts",
    "src/auth/users.ts",
    "src/secrets.ts",
    "deploy/worker.js",
    "scripts/release.ts",
    "admin/.env",
    "tests/stub.yml",
  ])
    assert.throws(() => checks(["src/main.ts", "tests/x.test.mjs", p]));
  assert.throws(() => checks(["tests/only.test.ts"]));
  assert.ok(failedAssertion({ status: 1, stdout: "AssertionError [ERR_ASSERTION]" }));
  assert.ok(!failedAssertion({ status: 1, stderr: "Cannot find module" }));
});
test("one secondary repository receives diagnosis, failed-first regression, draft and no write into desktop state", async () => {
  const { develop, requestedCases } = await import("../bug-delivery.mjs");
  const { dispatchDevelopment } = await import("../bug-events.mjs");
  const primary = {
    ...c,
    hubUrl: "http://127.0.0.1:1",
    sourceToken: "fake",
    bugGovernance: {
      ...c.bugGovernance,
      mode: "review",
      live: true,
      eventSource: "bug-group",
      since: 1,
      delivery: { reviewer: "owner", include: [], since: 2, rule: "develop" },
    },
  };
  const repo = "acme/server",
    secondary = repoConfig(primary, repo),
    state = new Map(),
    work = repoState(secondary, state);
  let event;
  await dispatchDevelopment(secondary, 7, 0, "new", async (_, req) => {
    event = { ...JSON.parse(req.body), source: "bug-group" };
    return Response.json({ event: 1, routed: ["develop"] });
  });
  assert.deepEqual(requestedCases(secondary, [event]), [7]);
  assert.throws(() => requestedCases(primary, [event]));
  const phases = [],
    api = {
      get: async (path) =>
        !path
          ? { id: 2, owner: { id: 13 }, full_name: repo, default_branch: "main", has_issues: true }
          : path === "git/ref/heads/main"
            ? { object: { sha: "b".repeat(40) } }
            : path === "issues/7"
              ? { number: 7, title: "bug: test", state: "open", assignees: [], labels: [] }
              : [],
      candidates: async () => [],
    };
  const { fixturePlans, proposal } = await import("./review-fixture.mjs");
  const plans = fixturePlans(secondary);
  const run = () =>
    develop({
      plans,
      c: secondary,
      api,
      number: 7,
      state: work,
      rows: [{ repo, number: 7, created: true }],
      events: [{ repo, issue: 7, decision: "created", at: 5, bug: true }],
      onChange: async (v) => phases.push(v.stage),
      investigate: async (cfg, _i, _r, a, _api, proof) => {
        assert.equal(cfg.repo, repo);
        if (!a) return { ...proposal, ready: true, root: "reason", evidence: "location", test: "plan" };
        await proof({ base: a.base, red: true, green: true, sha: "c".repeat(40) });
        return { number: 12, state: "open", draft: true };
      },
    });
  const first = await run();
  assert.equal(first.stage, "proposed");
  plans.answer(first.plan, "owner", "approve", "");
  const result = await run();
  assert.equal(result.pr, 12);
  assert.equal(work.get("delivery:7").green, true);
  assert.equal(state.get("delivery:7"), undefined);
  assert.deepEqual(phases, ["diagnosing", "proposed", "repairing", "draft"]);
});
test("a managed branch name alone is never proof of a green test", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "progress-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const row = {
    number: 7,
    title: "渲染",
    priority: "P2",
    stage: "草稿",
    count: 1,
    records: 1,
    owner: "dev",
    pr: {
      number: 13,
      checks: "FAILURE",
      linked: true,
      state: "OPEN",
      headRefName: "bug-feedback/7",
      isDraft: true,
      headRefOid: "a".repeat(40),
    },
  };
  const [card] = progressNotices({ ...c, stateDir: dir }, [row], () => false);
  assert.ok(card.title.includes("#13"));
  const { loadView } = await import("../../../../platforms/feishu/ui.mjs");
  assert.match(JSON.stringify(loadView(dir, card.text)), /GitHub 检查未通过/);
  assert.ok(!JSON.stringify(loadView(dir, card.text)).includes("回归验证已通过"));
});
