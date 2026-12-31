// A private-only alert must never fall back to a group or use another bot's receipt.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cardLayout } from "@agent-autoloop/a2ui/design";
import { privateNotices } from "../ports.mjs";
const hash = (v) => createHash("sha256").update(v).digest("hex");
const config = {
  grants: ["send", "media"],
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
test("only the reference reader can supply photo bytes and no storage location reaches chat", async () => {
  const calls = [];
  const card = cardLayout("operations", "创建中");
  card.children.push(
    card.node("pic", "Image", { url: "urn:petwins:creation-reference", variant: "avatar", description: "用户参考图" }),
  );
  const send = privateNotices(config, pin, async (endpoint, options) => {
    if (endpoint.endsWith("/im/v1/images")) {
      assert.ok(options.body instanceof FormData);
      assert.equal(options.body.get("image_type"), "message");
      return Response.json({ code: 0, data: { image_key: "img_ready" } });
    }
    return mock(calls)(endpoint, options);
  });
  await send({ ...post, view: card.view(), reference: async () => Buffer.from([255, 216, 255, 217]) });
  const content = calls.at(-1).body.content;
  assert.match(content, /img_ready/);
  assert.doesNotMatch(content, /urn:petwins|creation-orchestrator/);
  await send({
    ...post,
    view: card.view(),
    reference: async () => {
      throw Error("offline");
    },
  });
  assert.doesNotMatch(calls.at(-1).body.content, /img_ready/);
});
test("no media grant keeps the text card and never reads a photo", async () => {
  const calls = [];
  const c = cardLayout("operations", "创建中");
  c.children.push(
    c.node("pic", "Image", { url: "urn:petwins:creation-reference", variant: "avatar", description: "参考图" }),
    c.text("name", "小猫"),
  );
  let reads = 0;
  await privateNotices(
    { ...config, grants: ["send"] },
    pin,
    mock(calls),
  )({
    ...post,
    view: c.view(),
    reference: async () => {
      reads++;
    },
  });
  assert.equal(reads, 0);
  assert.match(calls.at(-1).body.content, /小猫/);
});
test("authenticated admin routes are exact and reject access parameters", async () => {
  for (const path of ["users/123?token=x", "pet-creations/a%2F..", "pet-creations/onboarding%3Ax?token=y"]) {
    const c = cardLayout("operations", "创建中");
    c.children.push(c.link("link", "详情", "https://admin.petwins.site/admin/" + path));
    const calls = [];
    await assert.rejects(privateNotices(config, pin, mock(calls))({ ...post, view: c.view() }));
    assert.equal(
      calls.some((c) => c.body?.msg_type),
      false,
    );
  }
});
test("account portrait and pet photo keep distinct image keys and only the reference is previewable", async () => {
  const calls = [];
  const card = cardLayout("operations", "私聊");
  for (const [id, name] of [
    ["owner", "account-avatar"],
    ["pet", "creation-reference"],
  ])
    card.children.push(card.node(id, "Image", { variant: "avatar", url: "urn:petwins:" + name, description: id }));
  let uploads = 0;
  const send = privateNotices(config, pin, async (endpoint, options) => {
    if (!endpoint.endsWith("/im/v1/images")) return mock(calls)(endpoint, options);
    uploads++;
    const data = Buffer.from(await options.body.get("image").arrayBuffer());
    return Response.json({ code: 0, data: { image_key: data.at(-1) === 1 ? "img_owner" : "img_pet" } });
  });
  const msg = {
    ...post,
    view: card.view(),
    referenceId: "same",
    avatarId: "same",
    reference: async () => Buffer.from([255, 216, 255, 2]),
    avatar: async () => new Response(Buffer.from([255, 216, 255, 1]), { headers: { "content-type": "image/jpeg" } }),
  };
  const ref = await send(msg);
  await send({ ...msg, ref });
  assert.equal(uploads, 2);
  const [owner, pet] = JSON.parse(calls.at(-1).body.content).body.elements;
  assert.deepEqual([owner.img_key, owner.preview, owner.corner_radius], ["img_owner", false, "50%"]);
  assert.deepEqual([pet.img_key, pet.preview], ["img_pet", true]);
  await send({ ...msg, ref, avatarId: "bad", avatar: async () => new Response("not an image") });
  assert.match(calls.at(-1).body.content, /🐾/);
  assert.match(calls.at(-1).body.content, /img_pet/);
});
