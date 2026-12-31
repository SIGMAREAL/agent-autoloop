// A private-only alert must never fall back to a group or use the wrong bot.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cardLayout } from "@agent-autoloop/a2ui/design";
import { privateNotices } from "../ports.mjs";
const hash = (v) => createHash("sha256").update(v).digest("hex");
const relay = { appId: "app", chatIds: [], directUser: "ou_owner" };
const config = {
  allowedConversations: [hash(relay.directUser)],
  cardNotifications: { enabled: true, program: "cli", profile: "private" },
};
const pin = hash("app\0ou_owner");
const c = cardLayout("operations", "小猫");
c.children.push(c.text("note", "正在创建"));
const post = { key: "stable", view: c.view(), tone: "info" };
test("group, redirected user, pin mismatch and wrong bot fail before sending", async () => {
  for (const other of [
    { ...relay, chatIds: ["oc_team"], directUser: null },
    { ...relay, directUser: "ou_else" },
    { ...relay, chatIds: ["oc_team"] },
  ])
    assert.throws(() => privateNotices(config, pin, other));
  assert.throws(() => privateNotices(config, "wrong", relay));
  let runs = 0;
  const send = privateNotices(config, pin, relay, async () => {
    runs++;
    return '{"appId":"other"}';
  });
  await assert.rejects(send(post));
  assert.equal(runs, 1);
});
test("only sends to pinned private identity, disables forwarding and patches by receipt", async () => {
  const messages = [];
  const send = privateNotices(config, pin, relay, async (_, args, body) => {
    if (args[0] === "whoami") return '{"appId":"app"}';
    messages.push({ args, data: JSON.parse(body) });
    return '{"ok":true,"identity":"bot","data":{"message_id":"om_once"}}';
  });
  const ref = await send(post);
  await send({ ...post, ref });
  assert.equal(ref, "om_once");
  const [sent, patched] = messages;
  assert.match(sent.args.join(" "), /--user-id ou_owner/);
  assert.equal(sent.args.includes("--chat-id"), false);
  assert.equal(sent.data.config.enable_forward, false);
  assert.equal(sent.data.config.update_multi, true);
  assert.match(patched.args.join(" "), /messages patch .*--message-id om_once/);
});
