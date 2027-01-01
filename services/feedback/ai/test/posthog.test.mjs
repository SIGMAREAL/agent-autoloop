// Prevent privilege leaks, stale approvals and accidental writes to the wrong project.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hash } from "../../../../platforms/core/rbac.mjs";
import { queryService, previewService, commitService } from "../services.mjs";
import { openControl, controlRequest, controlCard } from "../controls.mjs";
function fixture(t, role = "superadmin") {
  const dir = mkdtempSync(join(tmpdir(), "service-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  function save(name, v) {
    const path = join(dir, name);
    writeFileSync(path, v, { mode: 0o600 });
    return path;
  }
  const realm = hash("org"),
    actor = hash("me"),
    r = { realm, actor, conversation: actor, platform: "feishu", route: "dm" };
  const policy = {
    owner: [realm + ":" + (role === "superadmin" ? actor : hash("owner"))],
    roles: { [realm + ":" + actor]: role },
    routes: {
      dm: { realm, platform: "feishu", direct: true, allow: ["pages", "chat", "statistics", "detail", "business"] },
    },
  };
  const cfg = { readKeyFile: save("read", "readonly"), writeKeyFile: save("write", "writeonly") };
  const c = {
    platform: "feishu",
    viewStore: dir,
    access: { realm, direct: true, route: "dm", file: save("access", JSON.stringify(policy)) },
    integrations: { posthog: cfg },
  };
  const row = { id: 8, name: "原内测组", is_static: true, secret: "hidden" },
    calls = [];
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    assert.equal(opts.redirect, "error");
    assert.match(String(url), /^https:\/\/us.posthog.com\/api\/projects\/783473\//);
    calls.push([opts.method, opts.headers.Authorization]);
    if (opts.method === "PATCH") Object.assign(row, JSON.parse(opts.body));
    return Response.json(String(url).includes("/8/") ? row : { results: [row], next: null });
  });
  return { r, c, row, calls, cfg, policy };
}
const req = { action: "posthog.cohorts", id: "8", changes: { name: "第二轮内测" } };
test("operations can list cohorts without member data", async (t) => {
  const { r, c, calls } = fixture(t, "operations");
  const result = await queryService(c, r, { action: req.action });
  assert.match(JSON.stringify(result), /原内测组/);
  assert.doesNotMatch(JSON.stringify(result), /hidden/);
  await assert.rejects(queryService(c, r, { action: "posthog.members", id: "8" }));
  await assert.rejects(previewService(c, r, req));
  assert.equal(calls.length, 1);
});
test("ordinary users cannot inspect PostHog or use a borrowed private route", async (t) => {
  const { r, c, calls } = fixture(t, "member");
  await assert.rejects(queryService(c, r, { action: req.action }));
  assert.equal(calls.length, 0);
});
test("confirmation uses the write credential once and verifies by reading again", async (t) => {
  const { r, c, calls } = fixture(t);
  const plan = await previewService(c, r, req);
  const view = await openControl(c, { actor: r, id: "e1" }, "service", plan);
  assert.match(JSON.stringify(controlCard(view)), /第二轮内测/);
  const edits = { op: "confirm", rev: view.rev };
  const done = await controlRequest(c, r, view.id, edits);
  assert.equal(done.status, "complete");
  await assert.rejects(controlRequest(c, r, view.id, edits));
  assert.deepEqual(calls, [
    ["GET", "Bearer readonly"],
    ["GET", "Bearer readonly"],
    ["PATCH", "Bearer writeonly"],
    ["GET", "Bearer readonly"],
  ]);
});
test("concurrent edits invalidate a preview", async (t) => {
  const { r, c, row, calls } = fixture(t);
  const plan = await previewService(c, r, req);
  row.name = "其他人改过";
  await assert.rejects(commitService(c, r, plan));
  assert.ok(calls.every(([m]) => m === "GET"));
});
test("unknown fields, arbitrary paths, flag bypasses and reused credentials fail closed", async (t) => {
  const { r, c, calls, cfg } = fixture(t);
  for (const bad of [
    { ...req, id: "../keys" },
    { ...req, changes: { deleted: true } },
    { ...req, action: "posthog.flags", changes: { active: true } },
  ])
    await assert.rejects(previewService(c, r, bad));
  cfg.writeKeyFile = cfg.readKeyFile;
  await assert.rejects(previewService(c, r, req));
  assert.equal(calls.length, 0);
});
