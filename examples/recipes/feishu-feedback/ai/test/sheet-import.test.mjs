// A recalled or unrelated file must never be converted, and retrying an ACL failure must not create another sheet.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { AssetHistory } from "../asset-history.mjs";
import { SheetImports, sheetView } from "../sheet-import.mjs";
import { renderA2ui } from "../../../../../plugins/feishu-replies/ui.mjs";
const id = "a".repeat(64),
  token = "x".repeat(26),
  url = "https://example.feishu.cn/sheets/" + token;
function fixture(t, privateChat = false) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const m = {
    message_id: "om_request",
    msg_type: "text",
    updated: true,
    sender: { sender_type: "user", id: "ou_sender" },
    chat_id: "oc_here",
    chat_type: privateChat ? "p2p" : "group",
    create_time: "1780000000000",
    body: { content: JSON.stringify({ text: "转成在线表格" }) },
  };
  const f = {
    ...m,
    message_id: "om_file",
    msg_type: "file",
    create_time: String(Number(m.create_time) - 1500),
    body: { content: JSON.stringify({ file_name: "运营.xlsx", file_key: "file_test" }) },
  };
  const source = {
    messageId: m.message_id,
    createdAt: m.create_time,
    conversationId: createHash("sha256")
      .update(privateChat ? m.sender.id : m.chat_id)
      .digest("hex"),
  };
  const message = { content: JSON.parse(m.body.content) };
  const history = new AssetHistory({ db, get: () => ({ envelope: { source, message } }) }, () => [id], {
    get: async (mid) => (mid === m.message_id ? m : f),
    list: async () => ({ items: [f] }),
    download: async () => Buffer.from("original"),
  });
  let creates = 0,
    grants = [],
    member = false;
  const drive = {
    upload: async (name, b) => {
      assert.equal(name, "运营.xlsx");
      assert.equal(b.toString(), "original");
      return "media";
    },
    create: async () => {
      creates++;
      return "ticket";
    },
    result: async (ticket) => {
      assert.equal(ticket, "ticket");
      return { token, url };
    },
    sheets: async () => ["一", "二", "三"],
    canEdit: async () => member,
    grant: async (t, type, who) => {
      grants.push([t, type, who]);
      member = true;
    },
  };
  const run = async () => {
    const result = await history.find({ deliveryId: id });
    return { deliveryId: id, ref: result.items[0].ref };
  };
  return { history, m, f, drive, run, grants, count: () => creates };
}
test("the sender's earlier Excel becomes one verified editable sheet for the original chat, including after restart", async (t) => {
  const x = fixture(t);
  const input = await x.run();
  const grant = x.drive.grant;
  x.drive.grant = async () => {
    throw Error("permission_missing");
  };
  await assert.rejects(new SheetImports(x.history, x.drive).convert(input), /permission_missing/);
  x.drive.grant = grant;
  const sheet = await new SheetImports(x.history, x.drive).convert(input);
  assert.equal(sheet.url, url);
  assert.equal(sheet.count, 3);
  await new SheetImports(x.history, x.drive).convert(input);
  assert.equal(x.count(), 1);
  assert.deepEqual(x.grants, [[token, "openchat", "oc_here"]]);
  const card = await renderA2ui(sheetView(sheet));
  assert.equal(card.body.elements.find((e) => e.tag === "button").behaviors[0].default_url, url);
  await assert.rejects(renderA2ui(sheetView({ ...sheet, url: url.replace("feishu.cn", "feishu.cn.example.com") })));
});
test("a private request never grants the chat or CLI owner access", async (t) => {
  const x = fixture(t, true);
  const result = await new SheetImports(x.history, x.drive).convert(await x.run());
  assert.deepEqual(x.grants, [[token, "openid", "ou_sender"]]);
  assert.ok(result.privateChat);
});
test("a different sender, chat, recalled message or made-up reference cannot start a conversion", async (t) => {
  const x = fixture(t);
  const input = await x.run();
  const importer = new SheetImports(x.history, x.drive);
  await assert.rejects(importer.convert({ ...input, ref: "0".repeat(64) }));
  await assert.rejects(importer.convert({ ...input, deliveryId: "e".repeat(64) }));
  const source = { ...x.f };
  for (const changes of [
    { deleted: true },
    { chat_id: "oc_outside" },
    { sender: { id: "ou_other", sender_type: "user" } },
  ]) {
    Object.assign(x.f, source, { deleted: false }, changes);
    await assert.rejects(importer.convert(input));
  }
  x.m.deleted = true;
  await assert.rejects(importer.convert(input), /request_recalled/);
  assert.equal(x.count(), 0);
});
test("poll a pending ticket again without a second import, never share a URL belonging to another file", async (t) => {
  const x = fixture(t);
  const input = await x.run();
  const importer = new SheetImports(x.history, x.drive);
  x.drive.result = async () => {
    throw Error("sheet_import_pending");
  };
  await assert.rejects(importer.convert(input), /sheet_import_pending/);
  x.drive.result = async () => ({ token, url: url + "extra" });
  await assert.rejects(importer.convert(input), /invalid_sheet_result/);
  assert.equal(x.count(), 1);
  assert.equal(x.grants.length, 0);
});

test("a changed instruction cannot grant the group edit access even after the import finishes", async (t) => {
  const x = fixture(t);
  const input = await x.run();
  x.drive.sheets = async () => {
    x.m.body.content = JSON.stringify({ text: "等等，先不要分享" });
    return ["一"];
  };
  await assert.rejects(new SheetImports(x.history, x.drive).convert(input), /sheet_request_changed/);
  assert.equal(x.grants.length, 0);
});
test("a missing task status is not permission to recreate a sheet", async (t) => {
  const x = fixture(t);
  const input = await x.run();
  x.drive.create = async () => {
    throw Error("response_lost");
  };
  const sheets = new SheetImports(x.history, x.drive);
  await assert.rejects(sheets.convert(input), /response_lost/);
  await assert.rejects(sheets.convert(input), /sheet_import_unconfirmed/);
  assert.equal(x.grants.length, 0);
});
