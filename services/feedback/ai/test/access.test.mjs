// User roles cannot cross an application, tenant or conversation boundary.
import { test } from "node:test";
import assert from "node:assert/strict";
import { hash, decide, changeRole, principal } from "../../../../platforms/core/rbac.mjs";
const app = hash("org/app"),
  owner = hash("owner"),
  person = hash("person"),
  group = hash("group");
const policy = () => ({
  owner: [app + ":" + owner],
  roles: {},
  routes: {
    private: {
      platform: "feishu",
      realm: app,
      direct: true,
      allow: ["chat", "raw", "invite", "roles", "self", "review"],
      grants: { [person]: ["raw"] },
    },
    ops: {
      platform: "feishu",
      realm: app,
      conversation: group,
      allow: ["chat", "detail", "invite"],
      shared: ["detail"],
    },
    other: { platform: "slack", realm: hash("second"), conversation: group, allow: ["chat", "raw", "invite"] },
  },
});
const request = (route = "private", actor = person) => ({
  route,
  platform: route === "other" ? "slack" : "feishu",
  realm: route === "other" ? hash("second") : app,
  actor,
  conversation: route === "private" ? actor : group,
});
test("unknown operations and crossed destinations fail even for owner", () => {
  const p = policy();
  const o = request("private", owner);
  assert.equal(decide(p, o, "invite").role, "superadmin");
  for (const r of [
    { ...o, platform: "slack" },
    { ...o, realm: hash("forged") },
    { ...o, conversation: group },
    request("other", owner),
  ])
    assert.throws(() => decide(p, r, "invite"));
  assert.throws(() => decide(p, o, "shell"));
  assert.throws(() => decide(p, request("ops", owner), "raw"));
});
test("direct exception and group exception remain scoped", () => {
  const p = policy();
  assert.equal(decide(p, request(), "raw").role, "member");
  assert.throws(() => decide(p, request("private", hash("new")), "raw"));
  assert.equal(decide(p, request("ops"), "detail").role, "member");
  assert.throws(() => decide(p, request(), "detail"));
  assert.throws(() => decide(p, request("ops"), "invite"));
  assert.throws(() => decide(p, request("other"), "raw"));
});
test("admin cannot self-promote or appoint peers and scheduled jobs recheck revocation", () => {
  const p = policy(),
    o = request("private", owner),
    a = request(),
    target = hash("peer");
  changeRole(p, o, person, "admin");
  for (const [id, role] of [
    [person, "member"],
    [owner, "member"],
    [target, "admin"],
    [target, "superadmin"],
  ])
    assert.throws(() => changeRole(p, a, id, role));
  changeRole(p, a, target, "operations");
  const job = request("private", target);
  assert.equal(decide(p, job, "invite").role, "operations");
  changeRole(p, a, target, "member");
  assert.throws(() => decide(p, job, "invite"));
});
test("verified sender derives from transport, not message body", () => {
  const config = { platform: "feishu", access: { route: "ops", realm: app } };
  assert.deepEqual(principal(config, { conversationId: group, actorKey: person }), request("ops"));
  assert.throws(() => principal(config, { conversationId: group, actorId: owner }));
});
test("every tool in a batch is bound to the stored sender and event", async () => {
  const { requestScope } = await import("../authorization.mjs");
  const c = { platform: "feishu", access: { source: "tenant", realm: app, route: "private", direct: true } };
  const inbox = { eventType: "feishu.feedback" };
  assert.throws(() => requestScope(c, inbox, { events: [] }, "unknown", {}), /unregistered/);
  const event = {
    source: "tenant",
    subject: person,
    type: inbox.eventType,
    detail: JSON.stringify({ deliveryId: "a" }),
  };
  assert.throws(
    () => requestScope(c, inbox, { events: [event] }, "read_feedback", { deliveryId: "b" }),
    /wrong_request/,
  );
  assert.throws(
    () => requestScope(c, inbox, { events: [{ ...event, source: "other" }] }, "read_context", {}),
    /invalid_access/,
  );
});
test("device keys cannot manage the library or create shares", async () => {
  const { assetPermission } = await import("../../../../platforms/core/operations.mjs");
  assert.ok(assetPermission("GET", "/v1/assets", "key"));
  assert.ok(!assetPermission("GET", "/v1/assets", "binder"));
  assert.ok(!assetPermission("POST", "/v1/shares", "key"));
  assert.ok(!assetPermission("PUT", "/v1/devices", "bot"));
  assert.ok(!assetPermission("DELETE", "/v1/assets", "bot"));
});

test("managed platform or job without policy is denied and a running job notices revocation", async (t) => {
  const { jobFile } = await import("../../../../platforms/core/rbac.mjs");
  const { check, requestScope } = await import("../authorization.mjs");
  const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const dir = mkdtempSync(tmpdir() + "/job-");
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const config = dir + "/config",
    file = dir + "/policy";
  const save = (path, obj) => writeFileSync(path, JSON.stringify(obj), { mode: 0o600 });
  const p = policy();
  p.routes.private.allow.push("jobs", "notify");
  p.jobs = { creation: { enabled: true, creator: request("private", owner), actions: ["notify"] } };
  save(file, p);
  save(config, {});
  assert.throws(() => jobFile(config, "creation", "notify"));
  save(config, { authority: { file, job: "creation" } });
  jobFile(config, "creation", "notify");
  assert.throws(() => jobFile(config, "pr", "notify"));
  p.jobs.creation.enabled = false;
  save(file, p);
  assert.throws(() => jobFile(config, "creation", "notify"));
  for (const platform of ["slack", "feishu"]) {
    assert.throws(() => check({ platform }, {}, "chat"));
    assert.throws(() => requestScope({ platform }, {}, {}, "read_context", {}));
  }
});
test("development cannot be delegated by grants, group sharing or assigning admin", () => {
  const p = policy();
  p.routes.private.allow.push("develop");
  p.routes.private.grants[person].push("develop");
  p.roles[app + ":" + person] = "admin";
  p.routes.ops.allow.push("develop");
  p.routes.ops.shared.push("develop");
  assert.equal(decide(p, request("private", owner), "develop").role, "superadmin");
  assert.throws(() => decide(p, request(), "develop"));
  assert.throws(() => decide(p, request("ops", owner), "develop"));
  p.routes.private.disabled = ["develop"];
  assert.throws(() => decide(p, request("private", owner), "develop"));
});
