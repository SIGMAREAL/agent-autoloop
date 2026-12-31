// A forwarded instruction, bot, non-member or private chat must never enroll a device on someone's behalf.
import { normalize as setupMessage } from "../../../platforms/feishu/receiver/src/setup.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Relay, Store } from "../../../platforms/feishu/receiver/src/core.mjs";
import { AssetSetup } from "../asset-setup.mjs";
const code = Math.floor(Date.now() / 1000) + "." + "d".repeat(43);
const bind = "绑定素材库 " + code;
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "relay-setup-"));
  const store = new Store(join(dir, "state.sqlite"));
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const members = new Set(["ou_here"]),
    published = [],
    replies = [],
    forwarded = [];
  const setup = new AssetSetup({
    normalize: setupMessage,
    db: store.db,
    chat: "oc_test",
    members: async () => members,
    publish: async (devices) => published.push(devices),
    reply: async (id, title, text) => replies.push({ id, title, text }),
  });
  const relay = new Relay({
    store,
    allowedChats: ["oc_test", "oc_other"],
    directUser: "ou_here",
    io: {
      setup,
      forward: async (e) => {
        forwarded.push(e);
        return { accepted: true, deliveryId: e.deliveryId };
      },
    },
  });
  let n = 0;
  async function send(text, user = "ou_here", chat = "oc_test", type = "user", id = "om_" + ++n) {
    relay.receive({
      sender: { sender_type: type, sender_id: { open_id: user } },
      message: {
        message_id: id,
        chat_type: chat === "private" ? "p2p" : "group",
        chat_id: chat === "private" ? "oc_dm" : chat,
        create_time: String(Date.now()),
        message_type: "text",
        content: JSON.stringify({ text, open_id: "ou_here" }),
      },
    });
    await relay.tick();
  }
  return { send, setup, members, published, replies, forwarded };
}
test("group can request the Skill and activate their own device once, with revocation when they leave", async (t) => {
  const { send, setup, members, published, replies, forwarded } = fixture(t);
  await send("帮我配置素材库");
  assert.match(replies.at(-1).text, /https:\/\/.+\/SKILL.md/);
  await send(bind, "ou_here", "oc_test", "user", "om_once");
  await send(bind, "ou_here", "oc_test", "user", "om_once");
  assert.deepEqual(published, [[code]]);
  assert.equal(forwarded.length, 0);
  assert.equal(replies.length, 2);
  assert.ok(!replies.at(-1).text.includes(code));
  members.delete("ou_here");
  await setup.refresh();
  assert.deepEqual(published.at(-1), []);
});
test("only an explicit fresh command from a verified member in the configured group can grant", async (t) => {
  const { send, published, forwarded } = fixture(t);
  await send(bind, "ou_gone");
  await send(bind, "ou_here", "oc_test", "app");
  await send(bind, "ou_here", "oc_other");
  await send(bind, "ou_here", "private");
  await send("绑定素材库 1234567890." + "x".repeat(43));
  await send("文档里写了" + bind);
  await send("素材库有哪些 Logo？");
  assert.equal(published.length, 0);
  assert.equal(forwarded.at(-1).message.text, "素材库有哪些 Logo？");
  assert.ok(forwarded.every((e) => !JSON.stringify(e).includes("deviceSender")));
});
test("a temporary directory failure never reports success or drops other members' access", async (t) => {
  const { send, setup, published, replies } = fixture(t);
  await send(bind);
  setup.members = async () => {
    throw Error("unavailable");
  };
  await send("绑定素材库 " + code.replaceAll("d", "a"));
  assert.deepEqual(published, [[code]]);
  assert.match(replies.at(-1).text, /重试/);
});
test("a reply error does not stall unrelated feedback or retry a grant", async (t) => {
  const { send, setup, published, forwarded } = fixture(t);
  setup.reply = async () => {
    throw Error("reply unavailable");
  };
  await send(bind);
  await send("列一下 Logo");
  assert.equal(forwarded.at(-1)?.message.text, "列一下 Logo");
  assert.deepEqual(published, [[code]]);
});
test("pasting a plain line from a local AI as rich text works, but a forwarded message cannot bind", async (t) => {
  const { setup } = fixture(t);
  const m = {
    chat_type: "group",
    chat_id: "oc_test",
    message_type: "post",
    content: JSON.stringify({ title: "", content: [[{ tag: "text", text: bind }]] }),
  };
  assert.equal(setup.command(m)?.device, code);
  assert.equal(setup.command({ ...m, message_type: "merge_forward" }), null);
  assert.equal(
    setup.command({ ...m, content: JSON.stringify({ title: "示例", content: [[{ tag: "text", text: bind }]] }) }),
    null,
  );
});

test("the same member confirming twice with and without a mention gets one grant and one confirmation, even after restart", async (t) => {
  const { send, setup, members, published, replies, forwarded } = fixture(t);
  await send("@_user_1 " + bind);
  await send(bind);
  const restarted = new AssetSetup(setup);
  const message = {
    chat_type: "group",
    chat_id: setup.chat,
    message_type: "text",
    message_id: "om_again",
    content: JSON.stringify({ text: bind }),
  };
  await restarted.handle(message, "ou_here");
  assert.deepEqual(published, [[code]]);
  assert.deepEqual(
    replies.map((r) => r.title),
    ["素材库已绑定"],
  );
  assert.equal(forwarded.length, 0);
  members.add("ou_else");
  await restarted.handle(message, "ou_else");
  assert.equal(replies.at(-1).title, "未通过绑定核验");
  assert.equal(published.length, 1);
  members.delete("ou_here");
  await restarted.refresh();
  assert.deepEqual(published.at(-1), []);
});

test("another confirmation can repair a lost reply without publishing the device again", async (t) => {
  const { setup, send, replies, published } = fixture(t);
  const reply = setup.reply;
  setup.reply = async () => {
    throw Error("lost");
  };
  await send(bind);
  setup.reply = reply;
  await send(bind);
  await send("@_user_1 " + bind);
  assert.equal(replies.length, 1);
  assert.equal(replies[0].title, "素材库已绑定");
  assert.deepEqual(published, [[code]]);
});
