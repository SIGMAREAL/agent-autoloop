// A question about a specific invitation used to return unrelated daily totals or no attribution at all.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { invitationRequest, invitationReport } from "../invitation-stats.mjs";
import { operationsReceipt } from "../completion.mjs";
import { readMessage } from "../../../../worker/contract.ts";
import { renderReply } from "../../../../platforms/feishu/channel.ts";

const labels = { ABCD1234: "甲校猫协", XY999999: "乙校" };
const at = "2026-12-29T06:30:00Z";
test("an invitation follow-up covers all configured codes cumulatively, or one school within Shanghai dates", () => {
  const all = invitationRequest({ invitationCodes: "configured" }, labels, at);
  assert.deepEqual(all.codes, Object.keys(labels));
  assert.equal(all.from, undefined);
  const range = invitationRequest({ invitationCodes: ["甲校", "abcd1234"], days: 1 }, labels, at);
  assert.deepEqual(range.codes, ["ABCD1234"]);
  assert.equal(range.from, "2026-12-28T16:00:00.000Z");
  assert.throws(() => invitationRequest({ invitationCodes: ["无此学校"] }, labels, at));
  assert.throws(() => invitationRequest({ invitationCodes: ["x' OR 1=1 --"] }, labels, at));
  assert.throws(() => invitationRequest({ invitationCodes: "configured" }, {}, at));
  assert.throws(() => invitationRequest({ invitationCodes: [], days: 1 }, labels, at));
});

test("authorized A2UI shows used codes, zeroes, missing codes and linked accounts, keeping contacts outside MCP", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "invite-cards-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const key = "b".repeat(64);
  const response = {
    at,
    totals: { uses: 3, accounts: 2, signups: 1 },
    invitations: [
      { code: "ABCD1234", found: true, uses: 3, accounts: 2, signups: 1 },
      { code: "XY999999", found: true, uses: 0, accounts: 0, signups: 0 },
      { code: "UNKNOWN", found: false, uses: 0, accounts: 0, signups: 0 },
    ],
    details: [
      {
        code: "ABCD1234",
        registered: at,
        redeemed: at,
        id: "private-id",
        name: "A|B",
        signup: true,
        phone: "12345678901",
      },
      {
        code: "ABCD1234",
        registered: "2026-12-28T02:00:00Z",
        redeemed: at,
        id: "another-id",
        context: "first_pet_bootstrap",
      },
    ],
  };
  const result = invitationReport(dir, labels, response);
  assert.doesNotMatch(JSON.stringify(result), /private-id|12345678901|another-id/);
  const answer =
    "完成\n\n```agent-autoloop\n" +
    JSON.stringify({ notice: [{ key, title: "查询", text: "结果", fyi: true }] }) +
    "\n```";
  const { receipt } = readMessage(operationsReceipt(answer, { ...result, presentation: "report" }, key));
  const card = await renderReply({ ...receipt.notice[0], kind: "notice", state: "closed", rule: "ops" }, "ops", dir);
  const tables = card.body.elements.filter((e) => e.tag === "table");
  assert.deepEqual(
    tables.map((t) => t.rows.length),
    [3, 2],
  );
  assert.match(JSON.stringify(tables[0].rows[0]), /甲校猫协/);
  assert.match(JSON.stringify(tables[0].rows[1]), /"0"/);
  assert.match(JSON.stringify(tables[0].rows[2]), /未找到/);
  for (const value of ["private-id", "12345678901", "A|B", "创建宠物", "2026-12-29 14:30:00"])
    assert.ok(JSON.stringify(tables[1]).includes(value), value);
});

test("new school labels survive a fresh lookup and cannot be invented, swapped or overwritten", async (t) => {
  const { DatabaseSync } = await import("node:sqlite");
  const { saveSchools, schoolLabels } = await import("../school-labels.mjs");
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const text = "@_user_1 你按照这个绑定一下学校，一一对应的：CODE1111\t丙大学猫协\nCODE2222 丁大学\n把有注册的排在前面";
  const pairs = { CODE1111: "丙大学猫协", CODE2222: "丁大学" };
  const known = { ...labels };
  assert.throws(() => saveSchools(db, known, text, { CODE1111: "丁大学" }));
  assert.throws(() => saveSchools(db, known, "不要绑定 CODE1111 丙大学猫协", { CODE1111: "丙大学猫协" }));
  assert.throws(() => saveSchools(db, known, "查询 CODE1111 丙大学猫协", { CODE1111: "丙大学猫协" }));
  for (const message of [
    "查一下 CODE1111 丙大学猫协 关联了多少账号？",
    "解除绑定 CODE1111 丙大学猫协",
    "不绑定 CODE1111 丙大学猫协",
    "CODE1111 丙大学猫协 已绑定吗",
    "请查询绑定 CODE1111 丙大学猫协 的注册人数",
    "你能绑定 CODE1111 丙大学猫协 吗？",
  ]) {
    assert.throws(() => saveSchools(db, known, message, { CODE1111: "丙大学猫协" }), /explicit_binding_required/);
  }
  saveSchools(db, known, text, pairs);
  saveSchools(db, known, text, pairs);
  assert.throws(() => saveSchools(db, known, "CODE1111是另一所大学，你绑定一下", { CODE1111: "另一所大学" }));
  saveSchools(db, known, "这个CODE3333是戊学院猫协，你绑定一下", { CODE3333: "戊学院猫协" });
  const saved = schoolLabels(db, known);
  assert.deepEqual(saved, { ...known, ...pairs, CODE3333: "戊学院猫协" });
  assert.deepEqual(invitationRequest({ invitationCodes: ["戊学院"] }, saved).codes, ["CODE3333"]);
});

test("signup order and cross-code distinct counts are shared by the agent and visible A2UI card", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "invite-rank-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const report = invitationReport(dir, labels, {
    at,
    bound: 3,
    totals: { uses: 5, accounts: 2, signups: 2 },
    invitations: [
      { code: "NOHITS", found: true, uses: 1, accounts: 1, signups: 0 },
      { code: "XY999999", found: true, uses: 1, accounts: 1, signups: 1 },
      { code: "ABCD1234", found: true, uses: 3, accounts: 2, signups: 2 },
    ],
    details: [],
  });
  assert.deepEqual(
    report.invitations.map((i) => i.code),
    ["ABCD1234", "XY999999", "NOHITS"],
  );
  assert.match(report.countingMethod, /跨邀请码.*去重/);
  const card = await renderReply({ ...report.uiCards[0], kind: "notice", state: "closed", rule: "ops" }, "ops", dir);
  const rendered = JSON.stringify(card);
  assert.match(rendered, /跨邀请码.*去重/);
  assert.match(rendered, /本群保存 3 组/);
  assert.match(rendered, /2 人在注册时填码/);
  assert.ok(rendered.indexOf("甲校猫协") < rendered.indexOf("乙校"));
});

test("verified signups and missing audit evidence stay distinct in the group card", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "verified-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const counts = { uses: 3, accounts: 3, signups: 1, unverified: 1 };
  const report = invitationReport(dir, labels, {
    at,
    totals: counts,
    invitations: [{ ...counts, code: "ABCD1234", found: true }],
    details: [],
  });
  const payload = await renderReply({ ...report.uiCards[0], kind: "notice", state: "closed", rule: "ops" }, "ops", dir);
  const content = JSON.stringify(payload);
  assert.doesNotMatch(content, /1 秒|估计|估算|注册约/);
  assert.match(content, /1 人在注册时填码/);
  assert.match(content, /待核验/);
  assert.match(content, /待核验[^0-9]*1 人/);
});

test("the Feishu card explains who entered the code when, without treating a guest use as a person", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "invite-plain-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const totals = { uses: 8, accounts: 7, signups: 6, guest_uses: 1, at_creation: 1, creation_only: 1 };
  const report = invitationReport(dir, labels, {
    at,
    totals,
    invitations: [{ ...totals, code: "ABCD1234", found: true }],
    details: [],
  });
  const card = await renderReply({ ...report.uiCards[0], kind: "notice", state: "closed", rule: "ops" }, "ops", dir);
  const rendered = JSON.stringify(card);
  assert.match(rendered, /7 个已注册账号.*6 人在注册时填码.*另 1 人只在创建宠物时填码/);
  assert.match(rendered, /1 次是访客用码/);
  assert.doesNotMatch(rendered, /去重注册|授权回调|合并后的账号/);
});
test("a statistics projection rejects swapped, fictitious or malformed keys before merging rows", async () => {
  const { labelBinding } = await import("../school-labels.mjs");
  const table = { name: "test", chat: "a", columns: ["编号", "渠道"] };
  const binding = labelBinding({ labelTable: table }, async () => ({ complete: true, rows: [{ code: "CODE1111" }] }));
  const text = "绑定一下 CODE1111 甲大学，CODE2222 乙大学";
  const check = (values) => binding.validate({ rows: [{ values, quote: text }] }, { message: { text } });
  await check(["CODE1111", "甲大学"]);
  await assert.rejects(check(["CODE1111", "乙大学"]), /school_pair/);
  await assert.rejects(check(["中文", "乙大学"]), /invalid_school/);
  await assert.rejects(check(["CODE2222", "乙大学"]), /invitation_not_found/);
});
