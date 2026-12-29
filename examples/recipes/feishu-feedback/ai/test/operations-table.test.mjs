// A successful metrics lookup used to reach the Feishu adapter as a paragraph without the daily data.
import test from "node:test";
import assert from "node:assert/strict";
import { operationsReceipt } from "../completion.mjs";
import { readMessage } from "../../../../../worker/contract.ts";
import { renderReply } from "../../../../../plugins/feishu-replies/channel.ts";

const key = "d".repeat(64);
const answer = (text) =>
  "完成\n\n```agent-autoloop\n" + JSON.stringify({ notice: [{ key, title: "运营统计", text, fyi: true }] }) + "\n```";
const report = {
  daily: [
    { date: "2026-12-23", newUsers: 1, withDrag: 1, withoutDrag: 0, registrations: 1 },
    { date: "2026-12-24", newUsers: 2, withDrag: 1, withoutDrag: 1, registrations: 1 },
  ],
  totals: { newUsers: 2, withDrag: 1, withoutDrag: 1, registrations: 2 },
};
test("one stats answer gains an A2UI native daily table with period distinct totals, never the sum", async () => {
  const updated = operationsReceipt(answer("有两人创建过宠物。"), report, key);
  const { receipt } = readMessage(updated);
  const payload = await renderReply({ ...receipt.notice[0], rule: "ops", kind: "notice", state: "closed" }, "ops");
  const table = payload.body.elements.find((e) => e.tag === "table");
  assert.ok(table);
  assert.deepEqual(
    table.columns.map((c) => c.display_name),
    ["日期", "新增用户", "已拖拽", "无拖拽", "新注册"],
  );
  assert.equal(table.rows.length, 3);
  assert.equal(table.rows[0].col_0, "12-23");
  assert.equal(table.rows[2].col_1, "2");
  assert.equal(operationsReceipt(updated, report, key), updated);
});

test("do not add a second report or attach one to an unrelated response", () => {
  for (const text of ["a2ui:" + "b".repeat(64), "|日期|人数|\n|---|---|\n|今天|2|"]) {
    assert.equal(operationsReceipt(answer(text), report, key), answer(text));
  }
  assert.equal(operationsReceipt(answer("其他"), report, "e".repeat(64)), answer("其他"));
  assert.equal(operationsReceipt(answer("其他"), null, key), answer("其他"));
});
test("a long window keeps a totals table within the hub text limit", async () => {
  const many = { ...report, daily: Array(200).fill(report.daily[0]) };
  const { receipt } = readMessage(operationsReceipt(answer("历史趋势"), many, key));
  const notice = receipt.notice[0];
  assert.ok(notice.text.length <= 4000);
  const payload = await renderReply({ ...notice, rule: "ops", kind: "notice", state: "closed" }, "ops");
  const table = payload.body.elements.find((e) => e.tag === "table");
  assert.equal(table.rows[0].col_0, "时段去重");
  assert.equal(table.rows[0].col_1, "2");
});

test("a journey-only reply attaches the saved live card without requiring a daily activity table", () => {
  const card = { title: "新手引导", text: "a2ui:" + "f".repeat(64) };
  const result = operationsReceipt(answer("入口有人停下"), { totals: { people: 3 }, viewCard: card }, key);
  const messages = readMessage(result).receipt.notice;
  assert.equal(messages.length, 2);
  assert.equal(messages[1].text, card.text);
});
