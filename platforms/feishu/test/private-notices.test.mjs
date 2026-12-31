// A private-only alert must never fall back to a group or use another bot's receipt.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cardLayout } from "@agent-autoloop/a2ui/design";
import { privateNotices } from "../ports.mjs";
const hash = (v) => createHash("sha256").update(v).digest("hex");
const config = {
  appId: "app",
  appSecret: "secret",
  chatIds: [],
  directUser: "ou_owner",
  directChat: "oc_direct",
  allowedConversations: [hash("ou_owner")],
};
const pin = hash("app\0ou_owner");
const c = cardLayout("operations", "小猫");
c.children.push(c.text("note", "正在创建"));
const post = { key: "stable", view: c.view(), tone: "info" };
test("group, redirected user, pin mismatch and wrong bot fail before sending", async () => {
  for (const other of [
    { ...config, chatIds: ["oc_team"], directUser: null },
    { ...config, directUser: "ou_else" },
    { ...config, chatIds: ["oc_team"] },
    { ...config, appId: "wrong" },
  ])
    assert.throws(() => privateNotices(other, pin));
  assert.throws(() => privateNotices(config, "wrong"));
});
function mock(calls, chat = "oc_direct") {
  return async (url, options) => {
    const body = options.body && JSON.parse(options.body);
    calls.push({ url, method: options.method, body });
    const data = url.includes("/auth/")
      ? { tenant_access_token: "bot" }
      : url.includes("/chats/")
        ? { data: { chat_mode: "p2p" } }
        : options.method === "GET"
          ? { data: { items: [{ message_id: "om_once", chat_id: chat }] } }
          : { data: { message_id: "om_once", chat_id: chat } };
    return Response.json({ code: 0, ...data });
  };
}
test("only sends to pinned private identity, disables forwarding and patches by verified receipt", async () => {
  const calls = [];
  const send = privateNotices(config, pin, mock(calls));
  const ref = await send(post);
  await send({ ...post, ref });
  const sent = calls.find((c) => c.body?.msg_type);
  assert.equal(ref, "om_once");
  assert.match(sent.url, /receive_id_type=open_id/);
  assert.equal(sent.body.receive_id, config.directUser);
  assert.equal(sent.body.uuid, "stable");
  assert.deepEqual(JSON.parse(sent.body.content).config, {
    wide_screen_mode: true,
    enable_forward: false,
    update_multi: true,
  });
  assert.equal(calls.at(-1).method, "PATCH");
  assert.match(calls.at(-1).url, /messages\/om_once$/);
});
test("never patches a message in another conversation", async () => {
  const calls = [];
  await assert.rejects(privateNotices(config, pin, mock(calls, "oc_wrong"))({ ...post, ref: "om_once" }));
  assert.ok(!calls.some((c) => c.method === "PATCH"));
});
