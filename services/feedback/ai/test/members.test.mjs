// Opening DMs to employees used to drop everyone except the owner. Never share their state or replies.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Relay, Store } from "../../../../platforms/feishu/receiver/src/core.mjs";
import { messageRoutes } from "../../../../platforms/feishu/receiver/src/runtime.mjs";
import { dispatchOne } from "../intake.mjs";
import { memberContext, MemberInboxes } from "../members.mjs";
const hash = (s) => createHash("sha256").update(s).digest("hex");
const target = (port) => ({ url: "http://127.0.0.1:" + port + "/feishu", token: "key" + port });
const owner = { directUser: "ou_owner", target: target(3001) };
const cfg = {
  appId: "cli_test",
  chatIds: ["oc_group"],
  target: target(3000),
  memberDirect: { tenantKey: "team", target: target(3002) },
};
function dm(id, tenant = "team", sender_type = "user") {
  return {
    app_id: "cli_test",
    tenant_key: "team",
    sender: { sender_type, tenant_key: tenant, sender_id: { open_id: id } },
    message: {
      chat_id: "oc_private",
      chat_type: "p2p",
      message_type: "text",
      message_id: "om_" + id,
      content: JSON.stringify({ text: "request", open_id: "ou_owner", tenant_key: "team" }),
    },
  };
}
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "employee-"));
  const store = new Store(join(dir, "relay.sqlite"));
  const config = {
    stateDir: dir,
    contextRoot: dir,
    members: { appId: "cli_test", source: "members", owner: owner.directUser },
    rule: "employee",
    cardNotifications: { enabled: true },
    hubUrl: "http://127.0.0.1:3000/",
  };
  const boxes = new MemberInboxes(config);
  const other = [];
  const { forward, ...routes } = messageRoutes(cfg, owner, (dest) => async (e) => {
    if (dest.url === cfg.memberDirect.target.url) return boxes.accept(e);
    other.push(dest.url);
    return { accepted: true, deliveryId: e.deliveryId };
  });
  const relay = new Relay({ store, ...routes, io: { forward } });
  t.after(() => {
    boxes.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { relay, store, boxes, config, other, dir };
}
test("accept tenant users outside existing groups, keep owner route separate, drop unsigned or external identities", async (t) => {
  const { relay, store, other, boxes } = fixture(t);
  for (const e of [
    dm("ou_guest", "external"),
    dm("ou_guest", ""),
    dm("ou_guest", "team", "app"),
    dm("oc_bad"),
    { ...dm("ou_b"), app_id: "cli_bad" },
    { ...dm("ou_b"), tenant_key: "other" },
  ])
    assert.equal(relay.receive(e), false);
  assert.deepEqual(store.summary(), []);
  for (const id of ["ou_owner", "ou_a", "ou_b"]) {
    assert.equal(relay.receive(dm(id)), true);
    assert.equal((await relay.tick()).status, "forwarded");
    assert.equal(relay.receive(dm(id)), false);
  }
  assert.deepEqual(other, [owner.target.url]);
  assert.deepEqual(boxes.counts(), { pending: 2 });
});
test("members have separate inboxes and trusted destinations on restart; reject mixed or forged contexts", async (t) => {
  const { relay, config, boxes, dir } = fixture(t);
  const events = [];
  for (const id of ["ou_a", "ou_b"]) {
    relay.receive(dm(id));
    await relay.tick();
  }
  for (const { inbox, config: c } of boxes.entries.values()) {
    assert.equal(c.allowedConversations.length, 1);
    const user = JSON.parse(readFileSync(c.cardNotifications.relayConfig)).directUser;
    assert.equal(c.allowedConversations[0], hash(user));
    await dispatchOne(inbox, config, async (_, opts) => {
      const e = JSON.parse(opts.body);
      assert.equal(e.subject, hash(user));
      events.push({ ...e, source: "members" });
      return Response.json({ event: events.length, routed: ["employee"] });
    });
  }
  assert.equal(events.length, 2);
  const path = join(dir, "context.json");
  const resolve = (events) => {
    writeFileSync(path, JSON.stringify({ events }));
    return memberContext(config, path);
  };
  const [first, second] = events;
  const entry = boxes.entries.get(first.subject);
  assert.equal(resolve([first]).stateDir, entry.config.stateDir);
  assert.throws(() => entry.inbox.get(second.id), /unknown_feedback/);
  assert.throws(() => resolve(events), /member/);
  assert.throws(() => resolve([{ ...first, source: "other" }]), /member/);
  assert.throws(() => resolve([{ ...first, subject: "../" }]), /member/);
  assert.throws(() => new MemberInboxes({ ...config, newUserDrag: {} }), /member/);
  assert.throws(() => boxes.accept({ source: { conversationId: first.subject, memberUser: "ou_owner" } }), /member/);
  const more = new MemberInboxes(config);
  t.after(() => more.close());
  assert.equal(more.entries.size, 2);
  assert.deepEqual(more.counts(), boxes.counts());
});
test("only a verified member DM gets the owner's read scope, even when others claim the same identity", async (t) => {
  const { config, relay, dir } = fixture(t);
  config.operationsStats = { sshHost: "prod", readonlyRole: "reports" };
  config.members.fullAccessSubjects = [hash("ou_a")];
  for (const id of ["ou_a", "ou_b"]) {
    relay.receive(dm(id));
    await relay.tick();
  }
  const path = join(dir, "context.json");
  const resolve = (id) => {
    const event = { source: "members", type: "feishu.feedback", subject: hash(id), detail: "ou_a" };
    writeFileSync(path, JSON.stringify({ events: [event] }));
    return memberContext(config, path);
  };
  const authorized = resolve("ou_a");
  assert.deepEqual(authorized.newUserDrag, config.operationsStats);
  assert.equal(authorized.rawProductionData, true);
  const ordinary = resolve("ou_b");
  assert.ok(ordinary.operationsStats);
  assert.ok(!ordinary.newUserDrag && !ordinary.rawProductionData);
  assert.ok(!config.newUserDrag && !config.rawProductionData);
  writeFileSync(ordinary.cardNotifications.relayConfig, JSON.stringify({ appId: "cli_test", directUser: "ou_a" }));
  assert.throws(() => resolve("ou_b"), /unauthorized_member/);
});

test("pending DMs are withheld if the tenant changes before delivery", async (t) => {
  const { relay, store } = fixture(t);
  relay.receive(dm("ou_new"));
  const { forward, ...routes } = messageRoutes(
    { ...cfg, memberDirect: { ...cfg.memberDirect, tenantKey: "other" } },
    owner,
    () => () => assert.fail("cross-tenant"),
  );
  const replacement = new Relay({ store, ...routes, io: { forward } });
  assert.equal((await replacement.tick()).status, "withheld");
});
