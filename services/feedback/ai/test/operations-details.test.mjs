// A group authorized for details kept getting only totals or a request to supply its own numbers.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { detailDestination, operationsCards } from "../operations-view.mjs";
import { operationsReceipt } from "../completion.mjs";
import { readMessage } from "../../../../worker/contract.ts";
import { renderReply } from "../../../../platforms/feishu/channel.ts";

const dir = (t) => {
  const d = mkdtempSync(join(tmpdir(), "ops-details-"));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  return d;
};
const key = "b".repeat(64);
test("only a pinned single group, its relay and matching inbox can request detailed cards", (t) => {
  const stateDir = dir(t),
    chat = "oc_test",
    relayConfig = join(stateDir, "relay.json");
  const allowed = createHash("sha256").update(chat).digest("hex");
  const config = {
    stateDir,
    operationsDetailChatId: chat,
    allowedConversations: [allowed],
    cardNotifications: { enabled: true, relayConfig },
  };
  const events = [{ type: "feishu.feedback", detail: JSON.stringify({ deliveryId: key }) }];
  const resolve = (source = allowed, c = config, ev = events) =>
    detailDestination(c, () => ({ events: ev }), {
      get: (id) => {
        assert.equal(id, key);
        return { envelope: { source: { conversationId: source } } };
      },
    });
  writeFileSync(relayConfig, JSON.stringify({ chatIds: [chat] }));
  assert.equal(resolve(), stateDir);
  assert.equal(resolve(allowed, {}), undefined);
  assert.throws(() => resolve("other"), /detail_scope/);
  assert.throws(() => resolve(allowed, { ...config, allowedConversations: [allowed, "other"] }), /detail_scope/);
  assert.throws(() => resolve(allowed, config, []), /detail_scope/);
  writeFileSync(relayConfig, JSON.stringify({ chatIds: ["oc_other"] }));
  assert.throws(() => resolve(), /detail_scope/);
});

const at = "2026-12-22T16:30:00Z",
  totals = { newUsers: 1, registrations: 2, registeredCreators: 1, withDrag: 1, withoutDrag: 0 };
const stats = {
  totals,
  range: { from: "2026-12-22T16:00:00Z", to: "2026-12-23T15:00:00Z" },
  daily: [{ date: "2026-12-23", ...totals }],
};
const details = {
  accounts: [
    {
      id: "real-id",
      name: "name",
      email: "a@example.test",
      phone: "12345678901",
      registered: at,
      registration: true,
      creator: true,
    },
    { id: "only-registered", registered: at, registration: true },
  ],
  sessions: [0, 1].map((i) => ({
    id: "real-id",
    pet: "小|猫\n一",
    created: at,
    session: "s" + i,
    device: "device1",
    drags: i,
    lastDrag: i ? at : null,
  })),
  devices: [{ id: "real-id", device: "device1", os: "15.7.3", app: "0.1.100", channel: "website", drags: 1, feeds: 2 }],
};
const answer =
  "完成\n\n" +
  "```agent-autoloop\n" +
  JSON.stringify({ notice: [{ key, title: "运营", text: "有一位创建用户", fyi: true }] }) +
  "\n```";
async function tables(d, rows) {
  const result = { ...stats, presentation: "report", uiCards: operationsCards(d, stats, rows) };
  assert.doesNotMatch(JSON.stringify(result), /real-id|12345678901|example.test/);
  assert.equal(operationsReceipt(answer, result, "wrong"), answer);
  const notices = readMessage(operationsReceipt(answer, result, key)).receipt.notice;
  const all = [];
  for (const n of notices) {
    const card = await renderReply(
      { ...n, kind: "notice", state: "closed", rule: "ops" },
      "ops",
      d,
      undefined,
      undefined,
      undefined,
      undefined,
      { dir: d, chat: "oc_test" },
    );
    assert.ok(!card.body.elements.some((e) => e.tag === "button"));
    assert.ok(Buffer.byteLength(JSON.stringify(card)) < 30000);
    all.push(...card.body.elements.filter((e) => e.tag === "table"));
  }
  return all;
}
test("native group tables show complete account, device and creation rows even for retries or missing fields", async (t) => {
  const all = await tables(dir(t), details);
  assert.deepEqual(
    all.map((t) => t.rows.length),
    [1, 2, 2, 1],
  );
  for (const s of [
    "real-id",
    "only-registered",
    "12345678901",
    "a@example.test",
    "小|猫 一",
    "device1",
    "15.7.3",
    "0.1.100",
    "官网",
    "2026-12-23 00:30:00",
    "未提供",
    "是（拖拽 1 次）",
    "暂未确认",
    "无",
  ])
    assert.ok(
      all.some((t) => t.rows.some((r) => Object.values(r).includes(s))),
      s,
    );
});
test("a long result paginates without losing any creation records", async (t) => {
  const sessions = Array.from({ length: 180 }, (_, i) => ({ ...details.sessions[0], session: "creation-" + i }));
  const all = await tables(dir(t), { ...details, sessions });
  const ids = all.flatMap((t) => t.rows.flatMap((r) => Object.values(r))).filter((x) => x.startsWith("creation-"));
  assert.deepEqual(
    ids,
    sessions.map((s) => s.session),
  );
});
