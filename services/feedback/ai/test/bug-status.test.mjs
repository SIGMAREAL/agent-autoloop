// Keep status requests separate from user reports; never let a query dispatch a fix or leak progress.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadView, renderA2ui } from "../../../../platforms/feishu/ui.mjs";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { statusRequest } from "../bug-question.mjs";
import { describe, queryCards, finalNotices, answerQuestions, loadIssues } from "../bug-status.mjs";
import { dispatchOne } from "../intake.mjs";
const when = Date.UTC(2026, 11, 28);
const msg = (text) => ({ message: { type: "text", text }, attachments: [] });
const question = "@_user_1 现在有哪些一直在反馈的 BUG？";
const dir = mkdtempSync(join(tmpdir(), "bug-cards-"));
after(() => rmSync(dir, { recursive: true, force: true }));
const rendered = (card) => renderA2ui(loadView(dir, card.text));
const asText = (rows, q) => JSON.stringify(loadView(dir, queryCards(dir, c.repo, rows, q)[0].text));
const c = {
  stateDir: dir,
  repo: "org/repo",
  rule: "intake",
  bugGovernance: { queryRule: "query", eventSource: "private", owner: "owner", base: "main" },
  allowedConversations: ["a".repeat(64)],
  hubUrl: "http://127.0.0.1:1234",
};
test("questions with mentions, issue numbers, progress and scope go to the read-only route", async () => {
  for (const q of [
    question,
    "#123 谁在处理？",
    "查一下 #123 的优先级",
    "现在有哪些一直在反馈的 BUG，反馈了几次、谁在处理、处理到哪了？",
    "列出历史19个BUG的反馈次数和处理进度",
    "哪些问题还没有人处理",
    "Bug #123 进展如何",
  ])
    assert.ok(statusRequest(msg(q)), q);
  for (const q of [
    "反馈一个 BUG，打开设置后闪退",
    "我遇到一个 bug，每次都崩溃，谁能处理？",
    "之前反馈的 #123 又出现了",
    "关闭 Bug #123",
    "这是新的报障",
    "BUG 返回时进度条卡住了",
    "发现问题，状态一直不刷新",
    "这个 Bug 修好后又崩了，谁在看？",
    "BUG 反馈",
  ])
    assert.equal(statusRequest(msg(q)), null, q);
  assert.equal(statusRequest({ ...msg(question), attachments: [{}] }), null);
  let routed;
  const inbox = {
    eventType: "feishu.feedback",
    pending: () => ({
      deliveryId: "x",
      envelope: { ...msg(question), source: { conversationId: c.allowedConversations[0] } },
    }),
    dispatched: () => {},
  };
  await dispatchOne(inbox, c, async (_, o) => {
    routed = JSON.parse(o.body);
    return Response.json({ event: 7, routed: ["query"] });
  });
  assert.equal(routed.type, "feishu.bug.query");
  assert.ok(!JSON.stringify(routed).includes(question));
});
const issue = {
  number: 9,
  title: "bug(app): 渲染错误",
  state: "OPEN",
  assignees: { nodes: [] },
  labels: { nodes: [] },
  timelineItems: { nodes: [] },
  comments: { totalCount: 0 },
};
const make = (opts = {}) =>
  describe({
    issue,
    events: [
      { kind: "report", person: "a", at: when, key: "orig" },
      { kind: "followup", at: when, key: "follow" },
      { kind: "unconfirmed", at: when, key: "maybe" },
    ],
    now: when,
    impact: 3,
    ...opts,
  });
test("the answer separates repeat evidence from extra records and never invents a handler", () => {
  const p = make();
  assert.equal(p.count, 1);
  assert.equal(p.records, 3);
  assert.equal(p.unknown, 1);
  assert.equal(p.owner, "未指派");
  const text = asText([p], statusRequest(msg(question)));
  for (const s of ["#9", "渲染错误", "1 次", "3 条", "未指派", "待排查", "建议"]) assert.ok(text.includes(s), s);
  const q = make({
    issue: { ...issue, assignees: { nodes: [{ login: "sam" }] }, labels: { nodes: [{ name: "P1" }] } },
  });
  assert.equal(q.priority, "P1");
  assert.equal(q.owner, "sam");
});
test("effective independent repeats raise priority; retries do not inflate raw counts", () => {
  const events = ["a", "b", "c"].map((person) => ({ at: when, person, kind: "report", key: person }));
  const p = make({ events: [...events, events[1]] });
  assert.equal(p.count, 3);
  assert.equal(p.records, 3);
  assert.equal(p.priority, "当日排查");
});
test("draft, progress, failed checks and merge stay silent; review and acceptance notify once", async () => {
  const pr = { number: 17, state: "OPEN", isDraft: false, headRefOid: "abc", checks: "SUCCESS", linked: true };
  const seen = new Map(),
    out = [];
  const push = (p) => {
    for (const card of finalNotices(c, [p], (key) => seen.has(key))) {
      assert.ok(card.fyi);
      seen.set(card.key, true);
      out.push(card);
    }
  };
  for (const p of [
    make(),
    make({ pr: { ...pr, isDraft: true } }),
    make({ pr: { ...pr, checks: "FAILURE" } }),
    make({ pr: { ...pr, state: "MERGED" } }),
    make({ pr: { ...pr, linked: false } }),
  ])
    await push(p);
  assert.equal(out.length, 0);
  await push(make({ pr }));
  await push(make({ pr }));
  await push(make({ release: "1.2 / Mac" }));
  await push(make({ release: "1.2 / Mac" }));
  await push(make({ release: "1.2 / Mac", accepted: true }));
  assert.equal(out.length, 2);
  const review = JSON.stringify(await rendered(out[0])),
    accept = JSON.stringify(await rendered(out[1]));
  assert.ok(review.includes("/pull/17"));
  assert.match(review, /待审核/);
  assert.doesNotMatch(review, /Ithaca/);
  assert.match(accept, /待验收/);
  assert.match(accept, /1.2 \/ Mac/);
  assert.ok(accept.includes("/issues/9"));
});
test("only authenticated group queries reply, once per original message", async () => {
  const id = "b".repeat(64),
    subject = c.allowedConversations[0];
  const event = { source: "private", type: "feishu.bug.query", subject, detail: JSON.stringify({ deliveryId: id }) };
  const saved = new Map(),
    sent = [];
  const run = (events) =>
    answerQuestions({
      c,
      events,
      read: () => ({ ...msg(question), source: { conversationId: subject } }),
      known: (key) => saved.has(key),
      snapshot: async () => [make()],
    }).then((cards) => {
      for (const card of cards) {
        assert.ok(card.fyi);
        saved.set(card.key, true);
        sent.push(card);
      }
    });
  await assert.rejects(run([{ ...event, source: "other" }]));
  await assert.rejects(run([{ ...event, subject: "wrong" }]));
  await run([event, event]);
  await run([event]);
  assert.equal(sent.length, 1);
});
test("live issue lookup refuses incomplete or unrelated responses", async () => {
  await assert.rejects(loadIssues("org/repo", [9], async () => ({ data: { repository: { i9: null } } })));
  await assert.rejects(
    loadIssues("org/repo", [9], async () => ({ data: { repository: { i9: { ...issue, number: 999 } } } })),
  );
});

test("repeat queries focus on repeat candidates, full historical list excludes later reports", () => {
  const one = { ...make({ events: [{ key: "only", kind: "report", at: when }] }), number: 11, historical: true };
  const other = { ...make(), number: 20 };
  const history = { ...make(), historical: true };
  const rows = [one, other, history];
  const q = statusRequest(
    msg("现在有哪些一直在反馈的 BUG？请把历史 19 个 BUG 的反馈次数、优先级、负责人和处理进度都列出来。"),
  );
  const full = asText(rows, q);
  assert.match(full, /#11 /);
  assert.match(full, /#9 /);
  assert.doesNotMatch(full, /#20 /);
  const brief = asText(rows, statusRequest(msg(question)));
  assert.doesNotMatch(brief, /#11 /);
  assert.match(brief, /#20 /);
});
test("snapshot errors return one clear failure without partial or cached claims", async () => {
  const event = {
    source: "private",
    type: "feishu.bug.query",
    subject: c.allowedConversations[0],
    detail: JSON.stringify({ deliveryId: "f".repeat(64) }),
  };
  const sent = await answerQuestions({
    c,
    events: [event],
    read: () => ({ ...msg(question), source: { conversationId: event.subject } }),
    known: () => false,
    snapshot: async () => {
      throw Error("private");
    },
  });
  assert.equal(sent.length, 1);
  assert.match(JSON.stringify(await rendered(sent[0])), /未能/);
  assert.doesNotMatch(JSON.stringify(await rendered(sent[0])), /private/);
});

test("nineteen historical issues fit one native paginated report and a single query links to the issue", async () => {
  const rows = Array.from({ length: 19 }, (_, i) => ({
    ...make(),
    number: i + 1,
    historical: true,
    title: "渲染 | 缺陷 " + i,
  }));
  const cards = queryCards(dir, c.repo, rows, { historical: true, all: true });
  assert.equal(cards.length, 1);
  const payload = await rendered(cards[0]);
  const table = payload.body.elements.find((e) => e.tag === "table");
  assert.equal(table.rows.length, 19);
  assert.equal(table.page_size, 10);
  assert.equal(table.columns.length, 3);
  assert.equal(table.rows[18].col_0, "#19 渲染 | 缺陷 18");
  assert.equal(table.rows[0].col_1, "1 次/3 条 · 🔵 本周");
  assert.match(table.rows[0].col_2, /未指派 · 待排查/);
  const detail = JSON.stringify(await rendered(queryCards(dir, c.repo, rows, { number: 7 })[0]));
  assert.match(detail, /issues\/7/);
  assert.doesNotMatch(detail, /issues\/8/);
});
