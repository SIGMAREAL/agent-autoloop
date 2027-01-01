// A forged command, a retry or a leaked action name must never create another batch.
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { verify, generateKeyPairSync } from "node:crypto";
import { hash } from "../../../../platforms/core/rbac.mjs";
import { execute, invitationViews } from "../business.mjs";
const id = hash("1"),
  actor = { actor: id, conversation: id, realm: hash("realm"), platform: "feishu", route: "private" };
const event = { actor, id, message: { text: "帮我创建2个邀请码，每个使用3次" } };
const service = {
  ...generateKeyPairSync("ed25519"),
  origin: "https://example.test",
  catalog: [
    { action: "invitations.create", method: "POST", path: "/v1/admin/invitations" },
    { action: "products.delete", method: "DELETE", path: "/v1/admin/products/{id}" },
  ],
};
const payload = { action: "invitations.create", body: { count: 2, maxUses: 3 } };
test("signed invitation creation and duplicate delivery return the same receipt", async () => {
  const db = new DatabaseSync(":memory:");
  let calls = 0;
  const mock = async (url, init) => {
    calls++;
    const path = "/v1/admin/invitations";
    assert.equal(url, service.origin + path);
    const message = [
      "v1",
      "POST",
      path,
      hash(init.body),
      "feishu",
      actor.realm,
      id,
      id,
      id,
      init.headers["X-Assistant-Time"],
    ].join("\n");
    assert.ok(
      verify(
        null,
        Buffer.from(message),
        service.publicKey,
        Buffer.from(init.headers.Authorization.replace("PetwinsAssistant ", ""), "hex"),
      ),
    );
    return Response.json(
      {
        codes: [
          { code: "FOO", maxUses: 3 },
          { code: "BAR", maxUses: 3 },
        ],
      },
      { status: 201 },
    );
  };
  const { confirm } = await execute(db, service, { ...event, id: hash("first") }, payload, mock);
  const approved = { ...event, message: { text: confirm } };
  const r = await execute(db, service, approved, payload, mock);
  assert.deepEqual(await execute(db, service, approved, payload, mock), r);
  const cards = JSON.stringify(invitationViews(r.codes));
  assert.match(cards, /FOO/);
  assert.match(cards, /3 次/);
  assert.match(cards, /admin\/invitations/);
  await assert.rejects(execute(db, service, event, { ...payload, body: { count: 1 } }, mock));
  assert.equal(calls, 1);
});
test("ambiguous writes are held and unrelated actions and paths are rejected", async () => {
  const db = new DatabaseSync(":memory:");
  let calls = 0;
  const send = async () => {
    calls++;
    throw Error("connection lost");
  };
  const { confirm } = await execute(db, service, { ...event, id: hash("first") }, payload, send);
  const approved = { ...event, message: { text: confirm } };
  for (const args of [payload, payload, { action: "admin.create" }, { action: "products.delete", id: "../users" }])
    await assert.rejects(execute(db, service, approved, args, send));
  assert.equal(calls, 1);
});
test("deletion requires matching private confirmation, is single-use and cannot change targets", async () => {
  const db = new DatabaseSync(":memory:");
  let calls = 0;
  const args = { action: "products.delete", id: "p1" };
  const send = async (url, init) => {
    calls++;
    assert.equal(init.method, "DELETE");
    assert.ok(url.endsWith("/p1"));
    return new Response(null, { status: 204 });
  };
  const pending = await execute(db, service, event, args, send);
  assert.equal(calls, 0);
  const approved = { ...event, id: hash("next"), message: { text: pending.confirm } };
  await assert.rejects(execute(db, service, approved, { ...args, id: "p2" }, send));
  await execute(db, service, approved, args, send);
  await assert.rejects(execute(db, service, { ...approved, id: hash("other") }, args, send));
  assert.equal(calls, 1);
});

test("invitation counts and limits must be confirmed and fit the notice budget", async () => {
  const db = new DatabaseSync(":memory:");
  const send = () => assert.fail("unconfirmed write");
  const request = { ...event, message: { text: "创建1个邀请码，每个最多使用20次" } };
  const wrong = { ...payload, body: { count: 20, maxUses: 1 } };
  const r = await execute(db, service, request, wrong, send);
  assert.deepEqual(r.preview, wrong);
  await assert.rejects(
    execute(db, service, { ...event, message: { text: r.confirm } }, payload, send),
    /invalid_confirmation/,
  );
  await assert.rejects(execute(db, service, request, { ...payload, body: { count: 401 } }, send), /batch_limit/);
  assert.equal(invitationViews(Array.from({ length: 400 }, (_, i) => ({ code: String(i), maxUses: 1 }))).length, 10);
});
test("a quantity must come from the request, including Chinese numerals, never from a prefix or usage cap", async () => {
  const { businessTools } = await import("../business.mjs");
  const { z } = await import("zod");
  async function send(text, count) {
    const tools = {};
    businessTools(
      (k, d, s, f) => (tools[k] = f),
      z,
      { businessFile: "unused", access: { direct: true }, viewStore: "unused" },
      {},
      () => [{ ...event, message: { text } }],
      async (c, inbox, event, kind, args) => args,
    );
    return JSON.parse((await tools.create_invitations({ count })).content[0].text);
  }
  assert.equal((await send("生成两个邀请码，每个最多使用三次", 2)).count, 2);
  assert.equal((await send("生成二十三个", 23)).count, 23);
  assert.equal((await send("帮我创建2个邀请码", 2)).count, 2);
  assert.equal((await send("前缀 A2，每个用 2 次", 2)).count, undefined);
});
