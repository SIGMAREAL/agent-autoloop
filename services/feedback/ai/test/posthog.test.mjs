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
      dm: {
        realm,
        platform: "feishu",
        direct: true,
        allow: [
          "pages",
          "chat",
          "statistics",
          "detail",
          "business",
          "posthog_analytics",
          "posthog_detail",
          "posthog_cohorts",
          "posthog_rollouts",
        ],
      },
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
test("revoking a role prevents a pending confirmation", async (t) => {
  const { r, c, policy, calls } = fixture(t, "admin");
  const plan = await previewService(c, r, req);
  const view = await openControl(c, { actor: r, id: "e2" }, "service", plan);
  policy.roles[r.realm + ":" + r.actor] = "member";
  writeFileSync(c.access.file, JSON.stringify(policy));
  await assert.rejects(controlRequest(c, r, view.id, { op: "confirm", rev: view.rev }), /access_denied/);
  assert.equal(calls.length, 1);
});
test("a scoped grant permits only the specified service operation", async (t) => {
  const { r, c, policy } = fixture(t, "member");
  policy.routes.dm.grants = { [r.actor]: ["posthog_analytics"] };
  writeFileSync(c.access.file, JSON.stringify(policy));
  await queryService(c, r, { action: req.action });
  await assert.rejects(queryService(c, r, { action: "posthog.members", id: "8" }));
  await assert.rejects(queryService(c, { ...r, conversation: hash("group") }, { action: req.action }));
});
test("a changing rollout fingerprint invalidates even an identical percentage preview", async (t) => {
  const { r, c, cfg } = fixture(t);
  cfg.rolloutHost = "127.0.0.1";
  let seq = 0;
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    assert.equal(opts.method, "GET");
    assert.equal(String(url), "http://127.0.0.1:5199/api/rollouts");
    return Response.json([
      {
        id: "flag",
        title: "测试",
        expected: String(++seq).repeat(64),
        targets: { macos: { percent: 0 }, windows: { percent: 0 } },
      },
    ]);
  });
  const plan = await previewService(c, r, {
    action: "posthog.rollouts",
    id: "flag",
    changes: { targets: { macos: { percent: 20, cohort: 123 }, windows: { percent: 0 } } },
  });
  await assert.rejects(commitService(c, r, plan), /stale_control/);
  assert.equal(seq, 2);
});
test("funnel queries accept only structured events and stay on the read credential", async (t) => {
  const { r, c } = fixture(t);
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    assert.match(url, /query\/$/);
    assert.equal(opts.headers.Authorization, "Bearer readonly");
    assert.equal(JSON.parse(opts.body).query.kind, "FunnelsQuery");
    return Response.json({ results: [{ count: 2, name: "start", people: ["hidden"] }] });
  });
  const result = await queryService(c, r, { action: "posthog.funnel", steps: ["start", "end"] });
  assert.equal(result.rows[0].count, 2);
  assert.doesNotMatch(JSON.stringify(result), /hidden/);
});
test("explicit detail denials also prevent indirect access via edit previews", async (t) => {
  const { r, c, calls, policy } = fixture(t);
  policy.routes.dm.denies = { [r.actor]: ["detail"] };
  policy.routes.dm.allow.push("posthog_membership");
  writeFileSync(c.access.file, JSON.stringify(policy));
  await assert.rejects(queryService(c, r, { action: "posthog.members", id: "8" }), /access_denied/);
  await assert.rejects(
    previewService(c, r, {
      action: "posthog.members",
      id: "8",
      changes: { personId: "00000000-0000-4000-8000-000000000001", included: true },
    }),
    /access_denied/,
  );
  assert.equal(calls.length, 0);
});
test("static cohort verification follows offsets without requesting server-supplied URLs", async (t) => {
  const { r, c, policy } = fixture(t);
  policy.routes.dm.allow.push("posthog_membership");
  writeFileSync(c.access.file, JSON.stringify(policy));
  const personId = "00000000-0000-4000-8000-000000000001";
  t.mock.method(globalThis, "fetch", async (url) => {
    assert.ok(url.startsWith("https://us.posthog.com/"));
    return Response.json(
      url.endsWith("/8/")
        ? { id: 8, is_static: true, name: "名单" }
        : url.includes("offset=1")
          ? { results: [{ uuid: personId }] }
          : { results: [{ uuid: "other" }], next: "https://example.invalid/" },
    );
  });
  const plan = await previewService(c, r, {
    action: "posthog.members",
    id: "8",
    changes: { personId, included: false },
  });
  assert.equal(plan.request.当前.included, true);
});
test("an assignment change verifies the assignee after an empty 204 response", async (t) => {
  const { r, c, policy } = fixture(t);
  policy.routes.dm.allow.push("posthog_errors");
  writeFileSync(c.access.file, JSON.stringify(policy));
  const id = "00000000-0000-4000-8000-000000000001",
    assignee = { type: "user", id: 9 };
  let current = { type: "user", id: 2 };
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    if (opts.method === "PATCH") {
      current = JSON.parse(opts.body).assignee;
      return new Response(null, { status: 204 });
    }
    return Response.json({ id, assignee: current });
  });
  const plan = await previewService(c, r, { action: "posthog.errorRules", id, changes: { assignee } });
  await commitService(c, r, plan);
  assert.deepEqual(current, assignee);
});
