// A name in plain text, a different mention or an untrusted chat must never reach AI, downloads or replies.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Relay, Store } from "../src/core.mjs";
import { messageRoutes } from "../src/runtime.mjs";
const group = (chat_id, port) => ({
  chatId: chat_id,
  target: { url: "http://127.0.0.1:" + port + "/feishu", token: "key-" + port },
});
const config = {
  chatIds: ["oc_main"],
  target: group("oc_main", 4001).target,
  mentionGroups: { botOpenId: "ou_assistant", groups: [group("oc_alpha", 4002), group("oc_beta", 4003)] },
};
const dm = { directUser: "ou_me", target: group("oc_p2p", 4004).target };
function fixture(t, routes = config) {
  const dir = mkdtempSync(join(tmpdir(), "mention-groups-"));
  const store = new Store(join(dir, "relay.sqlite"));
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const sent = [],
    downloads = [];
  const { forward, ...options } = messageRoutes(routes, dm, (target) => async (envelope) => {
    sent.push([new URL(target.url).port, envelope.source.messageId]);
    return { accepted: true, deliveryId: envelope.deliveryId };
  });
  const relay = new Relay({
    store,
    ...options,
    io: {
      forward,
      download: async (m) => {
        downloads.push(m.message_id);
        return [];
      },
    },
  });
  const send = (id, chat, openId, type = "text", user = "user") =>
    relay.receive({
      sender: { sender_type: user, sender_id: { open_id: "ou_me" } },
      message: {
        message_id: id,
        chat_id: chat,
        chat_type: chat === "oc_p2p" ? "p2p" : "group",
        message_type: type,
        content: JSON.stringify({ text: "@猫在助手 @_user_1", mentions: [{ id: { open_id: "ou_assistant" } }] }),
        mentions: openId ? [{ key: "@_user_1", name: "猫在助手", id: { open_id: openId } }] : undefined,
      },
    });
  return { store, send, relay, sent, downloads };
}
test("drop ordinary chat, spoofed text, @all and other bots before any storage or attachment fetch", async (t) => {
  const { store, send, relay, downloads, sent } = fixture(t);
  for (const chat of ["oc_alpha", "oc_beta"]) {
    assert.equal(send("normal", chat, undefined, "file"), false);
    assert.equal(send("other", chat, "ou_other", "post"), false);
    assert.equal(send("all", chat, "all"), false);
    assert.equal(send("robot", chat, "ou_assistant", "text", "app"), false);
  }
  assert.equal(send("unrelated", "oc_else", "ou_assistant"), false);
  assert.deepEqual(store.summary(), []);
  assert.equal((await relay.tick()).status, "idle");
  assert.deepEqual([sent, downloads], [[], []]);
});
test("real @ mentions in text and rich posts are isolated by group; original group and DM are unaffected", async (t) => {
  const { send, relay, downloads, sent } = fixture(t);
  assert.ok(send("one", "oc_alpha", "ou_assistant"));
  assert.ok(send("two", "oc_beta", "ou_assistant", "post"));
  assert.ok(send("main", "oc_main"));
  assert.ok(send("dm", "oc_p2p"));
  for (let i = 0; i < 4; i++) assert.equal((await relay.tick()).status, "forwarded");
  assert.deepEqual(sent, [
    ["4002", "one"],
    ["4003", "two"],
    ["4001", "main"],
    ["4004", "dm"],
  ]);
  assert.deepEqual(downloads, ["two"]);
});
test("refuse ambiguous destinations, missing identity and duplicate subscriptions", () => {
  for (const groups of [
    [group("oc_main", 4002)],
    [group("oc_alpha", 4004)],
    [group("oc_a", 4002), group("oc_a", 4003)],
    [group("oc_a", 4002), group("oc_b", 4002)],
  ]) {
    assert.throws(
      () => messageRoutes({ ...config, mentionGroups: { ...config.mentionGroups, groups } }, dm, () => () => {}),
      /invalid_mention/,
    );
  }
  assert.throws(
    () => messageRoutes({ ...config, mentionGroups: { groups: config.mentionGroups.groups } }, dm, () => () => {}),
    /invalid_mention/,
  );
});

test("a dedicated bug group accepts ordinary human messages, never bot echoes or an alias to an existing group", async (t) => {
  const route = group("oc_bugs", 4005);
  const { send, relay, sent } = fixture(t, { ...config, dedicatedGroups: [route] });
  assert.equal(send("echo", "oc_bugs", undefined, "text", "app"), false);
  assert.ok(send("bug", "oc_bugs"));
  await relay.tick();
  assert.deepEqual(sent, [["4005", "bug"]]);
  for (const conflict of [group("oc_alpha", 4006), group("oc_main", 4007), group("oc_other", 4001)]) {
    assert.throws(() => messageRoutes({ ...config, dedicatedGroups: [conflict] }, dm, () => () => {}));
  }
});
test("only the dedicated group carries a pseudonymous reporter from the authenticated event", async (t) => {
  const { relay, send } = fixture(t, { ...config, dedicatedGroups: [group("oc_bugs", 4005)] });
  const envelopes = [];
  relay.io.forward = async (e) => {
    envelopes.push(e);
    return { accepted: true, deliveryId: e.deliveryId };
  };
  for (const [chat, id] of [
    ["oc_bugs", "om_one"],
    ["oc_bugs", "om_two"],
    ["oc_main", "om_three"],
  ]) {
    send(id, chat);
    await relay.tick();
  }
  assert.match(envelopes[0].source.reporterKey, /^[a-f0-9]{64}$/);
  assert.equal(envelopes[0].source.reporterKey, envelopes[1].source.reporterKey);
  assert.ok(!JSON.stringify(envelopes).includes("ou_me"));
  assert.equal(envelopes[2].source.reporterKey, undefined);
});
