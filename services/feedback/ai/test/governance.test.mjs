// Prevent duplicate escalation, cross-chat notifications, unsafe repair dispatch and false closure.
import test from "node:test";
import assert from "node:assert/strict";
import { urgency, priorityLabel, rank, plan, systemic, processBatch, allowedPatch } from "../governance.mjs";
const now = Date.UTC(2026, 11, 29);
const report = (person, at = now, kind = "report") => ({ person, at, kind });
const issue = { number: 4, state: "open", title: "bug(app): crash", assignees: [], labels: [] };
const item = {
  issue,
  events: [report("a")],
  owner: "alice",
  now,
  analysis: { impact: 3, obstacle: "telemetry", next: "核对启动记录", root: "", test: "复现启动", related: [] },
};
test("frequency counts independent evidence, not echoes or unverified retries", () => {
  const events = [
    report("a"),
    report("a"),
    report("a", now - 86400000, "repeat"),
    report("a", now - 2 * 86400000, "repeat"),
    report("b", now - 15 * 86400000),
    report("c", now, "followup"),
    report(null),
    report("d"),
  ];
  assert.deepEqual(rank(events, now), { n: 3, multiplier: 4 });
  assert.equal(
    rank(
      Array.from("abcdefg", (x) => report(x)),
      now,
    ).multiplier,
    16,
  );
  assert.equal(rank([report(null), report(null)], now).n, 0);
});
test("use a module owner and schedule investigation even before root cause", () => {
  const p = plan({
    ...item,
    events: Array.from("abcde", (x) => report(x)),
    issue: { ...issue, assignees: [{ login: "bob" }] },
  });
  assert.equal(p.owner, "bob");
  assert.equal(p.priority, "插队评估");
  assert.equal(p.score, 48);
  assert.equal(p.stage, "排查");
  assert.equal(plan({ ...item, analysis: { ...item.analysis, emergency: true } }).priority, "立即止损");
});
test("two failures stop repairs, merged patches need release and acceptance", () => {
  const ready = { ...item, analysis: { ...item.analysis, root: "状态丢失", evidence: "src/a.ts:8", ready: true } };
  assert.equal(plan(ready).stage, "开发");
  assert.equal(plan({ ...ready, attempts: 2 }).stage, "人工接手");
  assert.equal(plan({ ...ready, pr: { state: "open" } }).stage, "待审");
  assert.equal(plan({ ...ready, pr: { merged_at: "yesterday" } }).stage, "待发布");
  assert.equal(plan({ ...ready, release: "1.2.0 / macOS" }).stage, "待验收");
  assert.equal(plan({ ...ready, release: "1.2.0 / macOS", accepted: true }).stage, "已验收");
  assert.equal(plan({ ...ready, issue: { ...issue, state: "closed" } }).stage, "已关闭待核对");
});
test("shared blockers need distinct cases, never collapse the product issues", () => {
  const p = plan(item);
  assert.equal(systemic([p, p]).length, 0);
  assert.deepEqual(systemic([p, { ...p, number: 5 }])[0].issues, [4, 5]);
});
test("a crash after the first write resumes only the unsent notice", async () => {
  const done = new Set(),
    calls = [];
  const io = {
    has: (k) => done.has(k),
    save: (k) => done.add(k),
    sync: async () => calls.push("issue"),
    notify: async () => {
      calls.push("notice");
      if (calls.length === 2) throw Error("offline");
    },
  };
  await assert.rejects(processBatch([plan(item)], io));
  await processBatch([plan(item)], io);
  await processBatch([plan(item)], io);
  assert.deepEqual(calls, ["issue", "notice", "notice"]);
});
test("repair allows only source plus regression, never workflow or secret changes", () => {
  assert.ok(allowedPatch(["src/a.ts", "tests/a.test.ts"]));
  for (const name of [".github/workflows/build.yml", "src/../secret.ts", "package.json", "src/.env", "scripts/ship.ts"])
    assert.ok(!allowedPatch([name, "tests/a.test.ts"]));
  assert.ok(!allowedPatch(["src/a.ts"]));
});
import { room } from "../../../../platforms/feishu/ports.mjs";
import { buildNotice, assertTarget, canDispatch, validateAnalysis } from "../bug-service.mjs";
test("enterprise bot and chat identity must both match, no source fallback", () => {
  const c = { target: "oc_private", tenantApp: "cli_enterprise", ownerOpenId: "ou_owner" };
  const chat = { owner_id: c.ownerOpenId, name: "BUG反馈", chat_type: "private", external: false };
  assertTarget(c, c.tenantApp, room(chat));
  assert.throws(() => assertTarget(c, "cli_personal", room(chat)));
  assert.throws(() => assertTarget(c, c.tenantApp, room({ ...chat, external: true })));
  const p = plan({ ...item, analysis: { ...item.analysis, raw: "secret" } });
  assert.ok(!buildNotice(p, "demo/test").includes("secret"));
});
test("only verified candidate references and safe diagnostics can leave the model", () => {
  const a = {
    symptom: "故障",
    reproduction: "not_run",
    steps: "待测",
    risk: "低",
    fix: "待确认",
    scope: "待确认",
    estimate: "待确认",
    ...item.analysis,
    related: [6, 9],
    gap: "",
    evidence: "",
    ready: false,
    emergency: false,
  };
  assert.deepEqual(validateAnalysis(a, [6]).related, [6]);
  assert.throws(() => validateAnalysis({ ...a, next: "@all ou_private" }, []));
});
test("a replay, old issue or external duplicate cannot start a repair", () => {
  const event = { at: 20, decision: "created", bug: true, kind: "report" };
  assert.ok(canDispatch([event], 10, true));
  assert.ok(!canDispatch([event], 10, false));
  assert.ok(!canDispatch([event], 21, true));
  assert.ok(!canDispatch([{ ...event, decision: "duplicate" }], 10, true));
});
import { cycle } from "../bug-cycle.mjs";
test("only a new created Bug drives the private pipeline, then a PR and release, with no replay writes", async () => {
  const records = new Map(),
    calls = [];
  const events = [
    { ...report("a"), key: "one", issue: 4, decision: "created", bug: true },
    { ...report("b", 1), issue: 6, decision: "created", bug: true, key: "old" },
  ];
  const g = { since: 10, owner: "alice", base: "main", live: true };
  const state = { get: (k) => records.get(k), set: (k, v) => records.set(k, v) };
  const a = { ...item.analysis, root: "丢失状态", ready: true, evidence: "src/a.ts:5" };
  let pr;
  const api = {
    get: async (path) => (path === "pulls" ? (pr ? [pr] : []) : path === "issues/4" ? issue : []),
    sync: async (p) => calls.push("sync:" + p.stage),
    candidates: async () => [],
  };
  const input = {
    state,
    api,
    events,
    now,
    c: { repo: "demo/test", bugGovernance: g },
    send: () => calls.push("private"),
    commits: new Map(),
    investigate: async (c, i, r, review) => {
      if (!review) return a;
      pr = { number: 8, state: "open" };
      return pr;
    },
  };
  await cycle(input);
  await cycle(input);
  await cycle(input);
  await cycle(input);
  assert.equal(calls.filter((x) => x === "sync:待审").length, 1);
  assert.ok(!calls.includes("sync:已验收"));
  pr.merged_at = "yesterday";
  await cycle(input);
  assert.equal(calls.at(-2), "sync:待发布");
});

test("GitHub assignments and private reminders retry independently when GitHub is down", async () => {
  const calls = [];
  const p = plan(item);
  await assert.rejects(
    processBatch([p], {
      has: () => false,
      save: (k) => calls.push(k),
      sync: async () => {
        throw Error("no GitHub");
      },
      notify: () => calls.push("private"),
    }),
  );
  assert.equal(calls.length, 2);
  assert.equal(calls[0], "private");
});

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Inbox } from "../intake.mjs";
import { readInbox } from "../bug-inbox.mjs";
import { FeedbackTools } from "../tools.mjs";
test("dedicated intake fails closed on general tasks, missing duplicate evidence and ambiguous destinations", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "bug-intake-"));
  const id = "a".repeat(64),
    conversationId = "f".repeat(64);
  const c = {
    stateDir: dir,
    allowedConversations: [conversationId],
    repo: "demo/test",
    bugGovernance: {},
    github: async () => ({ number: 9 }),
  };
  const inbox = new Inbox(dir, c.allowedConversations);
  t.after(() => {
    inbox.close();
    rmSync(dir, { recursive: true, force: true });
  });
  inbox.accept({
    schema: "petwins.feishu.message.v1",
    deliveryId: id,
    source: { conversationId, createdAt: String(now) },
    message: { type: "text", text: "example", content: {} },
    attachments: [],
  });
  const tools = new FeedbackTools(inbox, c);
  await assert.rejects(tools.decide({ deliveryId: id, decision: "duplicate", reason: "perhaps" }), /bug_evidence/);
  await assert.rejects(tools.createIssue({ deliveryId: id, title: "feature: hi", body: "x" }), /bug_title/);
  await tools.decide({ deliveryId: id, decision: "needs_info", reason: "BUG:gap missing steps" });
  assert.equal(readInbox(c, now).length, 0);
  assert.equal(readInbox(c, now - 1)[0].kind, "gap");
});

import { prepareDependencies } from "../bug-repair.mjs";
import { writeFileSync, existsSync, realpathSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
test(
  "a fresh repair can read its locked dependencies inside the checkout without running install hooks",
  { skip: process.platform === "win32" },
  (t) => {
    const dir = mkdtempSync(join(tmpdir(), "bug-deps-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    mkdirSync(join(dir, "fixture"));
    writeFileSync(join(dir, "fixture", "package.json"), JSON.stringify({ name: "fixture", version: "1.0.0" }));
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({
        name: "demo",
        version: "1.0.0",
        dependencies: { fixture: "file:fixture" },
        scripts: { postinstall: "touch executed" },
      }),
    );
    execFileSync(
      "npm",
      ["install", "--package-lock-only", "--ignore-scripts", "--offline", "--no-audit", "--no-fund"],
      { cwd: dir },
    );
    prepareDependencies(dir);
    assert.ok(realpathSync(join(dir, "node_modules", "fixture", "package.json")).startsWith(realpathSync(dir) + "/"));
    assert.ok(!existsSync(join(dir, "executed")));
  },
);

test("diagnosis preserves technical comparisons in plain text and reports only invalid field names", () => {
  const a = {
    symptom: "症状",
    reproduction: "not_run",
    steps: "待测",
    risk: "低",
    fix: "待确认",
    scope: "待确认",
    estimate: "待确认",
    ...item.analysis,
    related: [],
    gap: "",
    evidence: "length > 2000",
    ready: false,
    emergency: false,
  };
  assert.equal(validateAnalysis(a, []).evidence, "length ＞ 2000");
  for (const next of [
    "private@example.org",
    "@all",
    "ou_personal",
    "https://example.org",
    "Bearer abcdefghijklmnopqrstuvwxyz",
  ]) {
    assert.throws(
      () => validateAnalysis({ ...a, next }, []),
      (e) => e.code === "invalid_analysis_next" && !e.message.includes(next),
    );
  }
});
import { outputSchema } from "../bug-service.mjs";
test("Codex receives closed output schemas for investigation and repair", () => {
  for (const repair of [false, true]) {
    const s = JSON.parse(outputSchema(repair));
    assert.equal(s.additionalProperties, false);
    assert.deepEqual(s.required, Object.keys(s.properties));
    assert.equal(s.required.includes(repair ? "verified" : "root"), true);
  }
});

test("card colors track planning, not IDs or repeated screenshots", () => {
  const reports = Array.from({ length: 5 }, (_, i) => report(String(i)));
  for (const [impact, n, emergency, label] of [
    [1, 1, false, "🟢 待排期"],
    [3, 1, false, "🔵 本周"],
    [8, 1, false, "🟡 当日排查"],
    [1, 3, false, "🟡 当日排查"],
    [1, 5, false, "🟠 插队评估"],
    [8, 1, true, "🔴 立即止损"],
  ]) {
    const events = reports.slice(0, n),
      analysis = { impact, emergency };
    const p = urgency(analysis, events, now);
    assert.equal(p.priority, plan({ ...item, analysis, events }).priority);
    assert.equal(priorityLabel(p.priority), label);
  }
});
