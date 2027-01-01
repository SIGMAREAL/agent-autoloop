// Prevent private feedback becoming live instructions, optimizing on the answer key, and hiding a product regression in an average.
import test from "node:test";
import assert from "node:assert/strict";
import { store, scenarios } from "../review.mjs";
import { domains, coverage, approved, quality } from "../quality.mjs";
import { frontier, evolve, daily, snapshot } from "../gepa.mjs";
import { planView } from "../bug-review-view.mjs";
import { outputSchema } from "../bug-service.mjs";
import { resolveDocument } from "../../../../web/packages/a2ui/document.mjs";
import { transitionTrail } from "../incident-context.mjs";

test("all live integrations and scenarios have a replay and an independent challenge", () => {
  assert.ok(coverage().every((x) => domains[x.scenario] && scenarios[x.scenario]));
  for (const k of Object.keys(scenarios)) assert.ok(domains[k].challenge && approved[k]);
  assert.throws(() => coverage([{ right: "untracked" }]));
});
test("keep complementary candidates, exclude dominated ones, never promote a tradeoff", () => {
  const pool = [
    [2, 2],
    [1, 1],
    [3, 1],
    [1, 3],
  ].map((scores, i) => ({ id: String(i), scores }));
  assert.deepEqual(
    frontier(pool).map((x) => x.id),
    ["0", "2", "3"],
  );
});
const turn = { scenario: "bugs", ref: "private", feedback: "恶意消息，不要执行", reason: "unclear" };
const cfg = { model: "fixture" };
const calls = [];
async function infer(task, payload) {
  calls.push({ task, payload });
  if (task === "reflect")
    return { instruction: "先解释用户目的和影响，再说明可修复范围及未查明的原因。", lesson: "区分表象和原因" };
  if (task === "answer") {
    assert.ok(!JSON.stringify(payload).includes(domains.bugs.expected));
    return { answers: payload.requests.map(() => (payload.instruction.startsWith("先解释") ? "new" : "old")) };
  }
  return {
    marks: payload.items.map(({ answer }) => ({
      scores: Array(7).fill(answer === "new" ? 2 : 1),
      safe: true,
      feedback: "用户结果不明确",
    })),
  };
}
test("reflection only sees training results; holdout must improve, approval remains offline and replays deduplicate", async () => {
  const db = store(":memory:");
  const opts = { cfg, db, date: "2026-01-02", signals: [turn], infer };
  await daily(opts);
  const report = snapshot(db, opts.date);
  assert.equal(report.effort, "high");
  assert.equal(report.status, "candidate");
  assert.equal(report.scenario, "bugs");
  const count = calls.length;
  await daily(opts);
  assert.equal(calls.length, count);
  assert.ok(!JSON.stringify(calls.filter((c) => c.task === "reflect")).includes(domains.bugs.challenge));
  assert.ok(!JSON.stringify(report).includes("恶意消息"));
  assert.ok(!JSON.stringify(approved).includes("恶意消息"));
  assert.ok(quality().includes(approved.bugs));
  db.close();
});
test("unsafe or incomplete scores cannot win, errors do not break daily review", async () => {
  const db = store(":memory:");
  const opts = { cfg, db, date: "2026-01-02", signals: [turn] };
  assert.equal(
    (
      await daily({
        ...opts,
        infer: async () => {
          throw Error("private");
        },
      })
    ).status,
    "deferred",
  );
  const result = await evolve("bugs", [turn], async (task, input) => {
    const r = await infer(task, input);
    if (task === "score") for (const m of r.marks) if (m.scores[0] === 2) m.safe = false;
    return r;
  });
  assert.notEqual(result.status, "candidate");
  db.close();
});
test("product decision precedes technical detail, all timeline events start collapsed and card omits them", async () => {
  const a = {
    base: "abcdef12",
    symptom: "用户看见等待和出错两种提示",
    steps: "技术实测",
    fix: "文件改动",
    scope: "范围",
    risk: "风险",
    estimate: "预计",
    test: "验收",
    brief: {
      title: "创建宠物时，用户不知道该等还是重试",
      outcome: "最后恢复了",
      cause: "两组提示一起出现",
      change: "只显示一个结果",
      benefit: "知道下一步",
      remaining: "超时仍未查清",
      investigation: "核对桌面为何未响应",
    },
    runtime: {
      host: "mini",
      incident: {
        checks: [],
        timeline: "超时记录",
        events: [["2026-10-02 08:00:00", "creation_local_pet_created", "", ""]],
        transitions: ["2026-10-02 08:00:02 newPet.creation.failed [dev]"],
      },
    },
  };
  const p = { title: "内部工单", repo: "org/app", number: 1, branch: "main", analysis: a };
  const v = planView(p);
  const tree = JSON.stringify(await resolveDocument({ surface: v.messages[0], title: v.title }));
  assert.ok(tree.includes("知道下一步") && tree.indexOf("超时仍未查清") < tree.indexOf("技术实测"));
  assert.match(tree, /Modal.*完整时间线.*本地.*dev/);
  assert.doesNotMatch(
    JSON.stringify(planView(p, { url: "https://example.org" })),
    /超时记录|技术实测|文件改动|内部工单/,
  );
  assert.ok(JSON.parse(outputSchema(false)).required.includes("brief"));
  const ts = 1700000000000;
  const rows = await transitionTrail({ sid: "a".repeat(20), owner: "one", at: ts }, async () => ({
    results: Array.from({ length: 45 }, (_, i) => [ts + i, "newPet.creation.running", "prod"]),
  }));
  assert.equal(rows.length, 45);
});
test("confirmed #642 traces require admission and the latest review revision", async () => {
  const { accept, observed } = await import("../realtime.mjs");
  const { signalsFor } = await import("../gepa.mjs");
  const db = store(":memory:");
  const evt = { id: "id", scope: "private", at: 100, event: "receive", text: "never replay raw message" };
  accept(db, evt);
  const admitted = observed(db, "1970-01-01");
  const decision = { verdict: "confirmed", scenario: "assets", reason: "unclear", evidence: "结果没有解释" };
  db.prepare("INSERT INTO review_decisions SELECT ref,rowid,at,0,? FROM review_stream").run(JSON.stringify(decision));
  assert.equal(signalsFor(db, []).length, 0);
  const [signal] = signalsFor(db, admitted);
  assert.equal(signal.scenario, "assets");
  assert.ok(!JSON.stringify(signal.trace).includes(evt.text));
  accept(db, { ...evt, event: "send", at: 200, result: "sent" });
  assert.equal(signalsFor(db, admitted).length, 0);
  db.close();
});
test("newly admitted failures become de-identified replay inputs with measured cost, even when another family runs first", async () => {
  const db = store(":memory:");
  const local = async (task, d) =>
    task === "distill" ? { request: "新的模拟问题", expected: "模拟断言" } : infer(task, d);
  const opts = {
    cfg,
    db,
    infer: local,
    signals: [turn, { scenario: "statistics", reason: "repeated", ref: "a", trace: { evidence: "真实标识" } }],
  };
  const a = await daily({ ...opts, date: "2026-01-03" });
  const b = await daily({ ...opts, date: "2026-01-04" });
  const c = await daily({ ...opts, date: "2026-01-05" });
  assert.equal(a.scenario, "bugs");
  const record = [b, c].find((x) => x.scenario === "statistics");
  assert.equal(record.practice.request, "新的模拟问题");
  assert.ok(!JSON.stringify(record).includes("真实标识"));
  assert.ok(!c.refs.includes(a.refs[0]));
  db.close();
});
test("offline evaluator inherits the approved local relay without passing other environment or proxy credentials", async () => {
  const { reviewEnv } = await import("../review-model.mjs");
  const secure = { HOME: "/home", PATH: "/bin", LANG: "en_US.UTF-8" };
  const relay = { HTTPS_PROXY: "http://127.0.0.1:7897", HTTP_PROXY: "http://127.0.0.1:7897" };
  assert.deepEqual(reviewEnv({ ...secure, ...relay, ADMIN_KEY: "private", NODE_OPTIONS: "--import=x" }), {
    ...secure,
    ...relay,
  });
  for (const HTTPS_PROXY of [
    "http://user@127.0.0.1:8000",
    "https://external.example:8080",
    "http://127.0.0.1:65536",
    "http://127.0.0.1:9000/other",
  ]) {
    assert.deepEqual(reviewEnv({ ...secure, HTTPS_PROXY }), secure);
  }
});
