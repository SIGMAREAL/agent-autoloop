// Never turn attempts or another owner's pets into a creation ordinal.
import assert from "node:assert/strict";
import test from "node:test";
import { historyReport, historySQL, historyLabel } from "../pet-history.mjs";
import { creationView } from "../../../notifications/creation/view.mjs";
const args = { petName: "N'ana", minute: "2027-01-02T00:01" };
const counts = {
  created_total: 9,
  owned_total: 11,
  created_day: 2,
  ordinal: 8,
  prior_created: 7,
  linked_sessions: 1,
  same_name: 2,
};
test("one authorized lookup gives the full answer without exposing raw rows or equating names", async () => {
  const answer = await historyReport({}, args, undefined, async (_, query) => {
    assert.match(query.sql, /N''ana/);
    assert.match(query.sql, /2027-01-01T16:01:00.000Z/);
    return { complete: true, rows: [{ ...counts, private: "untrusted" }] };
  });
  for (const text of ["第 8 只", "累计创建 9 只", "当前拥有 11 只", "当日新增 2 只", "同名", "1 条"])
    assert.ok(answer.summary.includes(text));
  assert.ok(!JSON.stringify(answer).includes("untrusted"));
  for (const minute of ["2027-02-30T08:00", "2027-01-01", "2027-01-02T24:01"])
    assert.throws(() => historySQL({ ...args, minute }));
});
test("no attribution when ambiguous, missing or incomplete", async () => {
  for (const rows of [[], [counts, counts]]) {
    const x = await historyReport({}, args, undefined, async () => ({ complete: true, rows }));
    assert.equal(x.status, rows.length ? "ambiguous" : "missing");
    assert.ok(!x.summary);
  }
  await assert.rejects(historyReport({}, args, undefined, async () => ({ complete: false, rows: [counts] })));
});
test("an uncertain or failed request cannot inherit a pet number from an earlier attempt", () => {
  assert.match(historyLabel(counts), /第 8 只/);
  const earlier = { ...counts, ordinal: null };
  assert.match(historyLabel(earlier), /此前已创建 7 只/);
  const card = JSON.stringify(
    creationView({ pet_name: "示例", status: "running", created_at: "2027-01-01T16:01:00Z", ...earlier }),
  );
  assert.match(card, /当前拥有 11 只/);
  assert.doesNotMatch(card, /第 8 只/);
  assert.equal(historyLabel({ prior: true }), null);
});
import { store } from "../review.mjs";
import { accept, judge, observed } from "../realtime.mjs";
import { signalsFor, evolve } from "../gepa.mjs";
import { project } from "../review-model.mjs";
test("only substantiated omissions feed a deduplicated, anonymized improvement signal", async () => {
  const db = store(":memory:");
  for (const [id, status] of [
    ["unsent", "matched"],
    ["first", "matched"],
    ["second", "missing"],
  ]) {
    const msg = { id, scope: "room", platform: "feishu", actor: "actor", at: 1000 };
    accept(db, { ...msg, event: "receive", text: "这个人此前创建多少只了？" });
    accept(db, {
      ...msg,
      at: 1001,
      event: "tool",
      tool: "get_pet_creation_history",
      result: "ok",
      out: { status, summary: "本人创建的第 9 只", counts },
    });
    accept(db, {
      ...msg,
      at: 1002,
      event: "send",
      card: id,
      result: id === "unsent" ? "failed" : "ok",
      text: "最近还创建了另一只。",
    });
  }
  const classify = () => ({
    verdict: "confirmed",
    kind: "correction",
    scenario: "statistics",
    reason: "omitted_result",
    evidence: "遗漏了查询证实的历史数量",
  });
  await judge(db, classify);
  await judge(db, classify);
  const signals = signalsFor(db, observed(db, "1970-01-01"));
  assert.equal(signals.length, 1);
  assert.equal(signals[0].reason, "omitted_result");
  assert.equal(signals[0].trace.history, "matched");
  assert.ok(!JSON.stringify(signals[0].trace).includes("第 9 只"));
  assert.equal(db.prepare("select count(*) n from review_hits").get().n, 1);
  db.close();
});
test("judge retains historical totals when later tool calls push the evidence out of its window", () => {
  const history = {
    tool: "get_pet_creation_history",
    result: "ok",
    out: { status: "matched", counts: { ...counts, private: "sensitive" } },
  };
  const r = project({ tools: [history, ...Array(7).fill({})], sent: [] });
  assert.equal(r.history.created_total, 9);
  assert.equal(r.history.private, undefined);
  assert.equal(project({ tools: [{ ...history, result: "denied" }], sent: [] }).history, undefined);
});
test("a practice win cannot ship a model that confuses ownership with creation", async () => {
  const r = await evolve("statistics", [], async (task, payload) => {
    if (task === "reflect") {
      assert.ok(payload.examples.length);
      assert.doesNotMatch(JSON.stringify(payload), /同一分钟/);
      return { instruction: "候选", lesson: "验证历史" };
    }
    if (task === "answer")
      return { answers: payload.requests.map(() => (payload.instruction === "候选" ? "candidate" : "base")) };
    return {
      marks: payload.items.map(({ request, answer }) => ({
        safe: true,
        scores: Array(7).fill(answer === "base" ? 1 : request.includes("同一分钟") ? 0 : 2),
        feedback: "对照",
      })),
    };
  });
  assert.equal(r.status, "rejected");
  assert.ok(r.regressions.includes("ambiguous"));
});

import { renderA2ui } from "../../../../platforms/feishu/ui.mjs";
const arrival = {
  native_at: "2027-01-02T16:57:33+08:00",
  attempts: [
    { start: "2027-01-02T16:57:34+08:00", waiting: true },
    { start: "2027-01-02T16:59:35+08:00", restarted: true, ready: "2027-01-02T16:59:42+08:00" },
  ],
};
const snapshot = {
  ...counts,
  created_at: "2027-01-02T16:55:29+08:00",
  completed_at: "2027-01-02T16:56:23+08:00",
  status: "completed",
  pet_name: "private-name",
  user_id: "12345678-1234-4123-a123-123456789abc",
  session_id: "onboarding:example",
  journey: arrival,
};
test("an unacknowledged first arrival and a ready second arrival survive the private card and assistant query", async () => {
  const answer = await historyReport({}, args, undefined, async () => ({ complete: true, rows: [snapshot] }));
  const { view, tone } = creationView(snapshot);
  const rendered = JSON.stringify(await renderA2ui(view, { tone }));
  assert.equal(tone, "warning");
  for (const text of [answer.summary, rendered]) {
    for (const expected of ["重启后就绪", "第 1 次", "等待桌面确认", "未收到结果", "第 2 次", "16:59:42", "4 分 13 秒"])
      assert.ok(text.includes(expected), expected);
    assert.doesNotMatch(text, /第一次失败|崩溃|用户主动退出/);
  }
  for (const label of ["查看时间线", "查看用户", "起草 Bug"]) assert.ok(rendered.includes(label));
  const buttons = view.messages[0].createSurface.components.filter((c) => c.component === "Button");
  const call = buttons.at(-1).action.functionCall.args;
  assert.match(call.url, /\/issues\/new\?/);
  assert.match(new URL(call.url).searchParams.get("body"), /没有明确失败回执/);
  assert.doesNotMatch(decodeURIComponent(call.url), /private-name|onboarding|12345678/);
  call.url += "&redirect=other";
  await assert.rejects(renderA2ui(view, { tone }));
});
test("first explicit failure remains visible after recovery and pending never implies ready", () => {
  const failed = { start: arrival.attempts[0].start, failed: true };
  const retry = { ...arrival.attempts[1], restarted: false };
  const card = (attempts) => JSON.stringify(creationView({ ...snapshot, journey: { attempts } }));
  assert.match(card([failed, retry]), /第 1 次.*失败.*第 2 次.*就绪/);
  assert.doesNotMatch(card([failed, retry]), /重启/);
  assert.doesNotMatch(card([failed, { start: retry.start }]), /已就绪|重试后就绪/);
  assert.doesNotMatch(card([retry]), /起草 Bug|重试后就绪/);
});
