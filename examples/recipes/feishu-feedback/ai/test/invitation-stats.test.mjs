// A question about a specific invitation used to return unrelated daily totals or no attribution at all.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { invitationRequest, invitationReport } from "../invitation-stats.mjs";
import { operationsReceipt } from "../completion.mjs";
import { readMessage } from "../../../../../worker/contract.ts";
import { renderReply } from "../../../../../plugins/feishu-replies/channel.ts";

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
  const { receipt } = readMessage(operationsReceipt(answer, result, key));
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
