// The assistant must edit only the requesting owner's private draft, never live files or another person's patch.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { develop } from "../development.mjs";

test("edits are isolated, conflict checked and exportable without a shell", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "dev-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const source = join(dir, "source"),
    drafts = join(dir, "drafts");
  mkdirSync(source);
  const git = (...args) => execFileSync("git", args, { cwd: source });
  git("init", "-q");
  writeFileSync(join(source, "demo.mjs"), "export const a=1;\n");
  git("add", "demo.mjs");
  git("-c", "user.email=test@invalid", "-c", "user.name=Test", "commit", "-qm", "base");
  const revision = git("rev-parse", "HEAD").toString().trim();
  const owner = "a".repeat(64),
    realm = "b".repeat(64),
    file = join(dir, "access");
  const p = {
    owner: [realm + ":" + owner],
    roles: {},
    routes: { dm: { realm, platform: "feishu", direct: true, allow: ["develop"] } },
  };
  writeFileSync(file, JSON.stringify(p), { mode: 0o600 });
  const actor = { actor: owner, conversation: owner, realm, platform: "feishu", route: "dm" };
  const c = { access: { file, direct: true }, development: { source, drafts, revision } };
  const event = { actor, id: "c".repeat(64), message: { text: "请给助手改个功能" } };
  const run = (args, events = [event]) => develop(c, events, args);
  assert.throws(() => run({ action: "start" }, [event, event]));
  const { draft } = run({ action: "start" });
  assert.equal(run({ action: "start" }).draft, draft);
  const { sha } = run({ action: "read", draft, path: "demo.mjs" });
  const edit = { action: "write", draft, path: "demo.mjs", sha, text: "export const a=2;\n" };
  run(edit);
  assert.equal(run(edit).unchanged, true);
  assert.throws(() => run({ ...edit, text: "wrong" }), /conflict/);
  assert.equal(readFileSync(join(source, "demo.mjs"), "utf8"), "export const a=1;\n");
  for (const path of ["../escape", "/etc/passwd", ".git/config", "a/.gitignore", "--help", "a\\x"])
    assert.throws(() => run({ ...edit, path }), /path/);
  run({ action: "write", draft, path: "new.ts", sha: "new", text: "const value:number=1;\n" });
  assert.match(run({ action: "check", draft }).diff, /\+export const a=2/);
  assert.throws(() =>
    run({ action: "read", draft, path: "demo.mjs" }, [{ ...event, actor: { ...actor, actor: "d".repeat(64) } }]),
  );
  p.routes.dm.disabled = ["develop"];
  writeFileSync(file, JSON.stringify(p));
  assert.throws(() => run({ action: "check", draft }), /access_denied/);
});

test("approval pins the reviewed patch, survives a lost response and never confuses review with deployment", async (t) => {
  const { proposal, decision, advance } = await import("../work-orders.mjs");
  const dir = mkdtempSync(join(tmpdir(), "work-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const owner = "a".repeat(64),
    realm = "b".repeat(64),
    file = join(dir, "access");
  const p = {
    owner: [realm + ":" + owner],
    roles: {},
    routes: { dm: { realm, platform: "feishu", direct: true, allow: ["develop", "pages"] } },
  };
  writeFileSync(file, JSON.stringify(p), { mode: 0o600 });
  const actor = { actor: owner, conversation: owner, realm, platform: "feishu", route: "dm" };
  const c = {
    viewStore: dir,
    stateDir: dir,
    platform: "feishu",
    access: { file, direct: true, realm, route: "dm" },
    development: { repository: "sample/test", revision: "a".repeat(40) },
  };
  const job = {
    draft: "a".repeat(24),
    title: "提升可读性",
    plan: "减少重复表达",
    tests: "回答要有明确动作",
    changes: [{ path: "services/feedback/ai/reply-guide.md", mode: "100644", type: "blob", content: "规则" }],
    diff: "+规则",
  };
  const a = proposal(c, actor, job);
  const b = proposal(c, actor, { ...job, plan: "新范围" });
  assert.throws(() => decision(c, actor, a.id, "approve"));
  assert.throws(() => decision(c, { ...actor, actor: "d".repeat(64) }, b.id, "approve"));
  assert.equal(decision(c, actor, b.id, "approve").status, "approved");
  assert.throws(() => decision(c, actor, b.id, "approve"));
  let calls = 0;
  await advance(c, async () => {
    calls++;
    throw Error("unavailable");
  });
  assert.equal(decision(c, actor, b.id).status, "blocked");
  assert.equal(calls, 1);
  decision(c, actor, b.id, "retry");
  await advance(c, async () => ({ status: "review", pr: 3, head: "d".repeat(40) }));
  assert.equal(decision(c, actor, b.id).status, "review");
  assert.throws(() => decision(c, actor, b.id, "retry"));
  p.routes.dm.disabled = ["develop"];
  writeFileSync(file, JSON.stringify(p));
  await advance(c, async () => {
    calls++;
  });
  assert.equal(calls, 1);
});
test("a lost pull request receipt is reconciled against the approved commit without another PR", async (t) => {
  const { publish } = await import("../work-orders.mjs");
  const dir = mkdtempSync(join(tmpdir(), "order-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const owner = "a".repeat(64),
    realm = "b".repeat(64),
    file = join(dir, "access");
  const p = {
    owner: [realm + ":" + owner],
    roles: {},
    routes: { dm: { realm, platform: "feishu", direct: true, allow: ["develop", "pages"] } },
  };
  writeFileSync(file, JSON.stringify(p), { mode: 0o600 });
  const actor = { actor: owner, conversation: owner, realm, platform: "feishu", route: "dm" };
  const repository = "sample/test",
    revision = "c".repeat(40),
    head = "d".repeat(40),
    id = "e".repeat(64),
    tree = "f".repeat(40);
  const c = {
    platform: "feishu",
    access: { file, direct: true, realm, route: "dm" },
    development: { repository, revision },
  };
  const data = { revision, repository, actor, tree, title: "更新", plan: "摘要", tests: "回归", changes: [] };
  let ref,
    pr,
    posts = 0;
  const api = async (method, path, d) => {
    const key = path.slice(("repos/" + repository + "/").length);
    if (key === "git/ref/heads/main") return { object: { sha: revision } };
    if (key === "git/trees") return { sha: tree };
    if (key === "git/commits") return { sha: head };
    if (key === "git/refs") {
      ref = { ref: d.ref, object: { sha: head } };
      return ref;
    }
    if (key.startsWith("git/matching-refs")) return ref ? [ref] : [];
    if (key === "git/commits/" + head) return { tree: { sha: tree }, parents: [{ sha: revision }] };
    if (key === "pulls" && method === "GET") return pr ? [pr] : [];
    if (key === "pulls" && method === "POST") {
      posts++;
      const repo = { full_name: repository };
      pr = { number: 5, state: "open", head: { ref: d.head, sha: head, repo }, base: { ref: "main", repo } };
      throw Error("lost_response");
    }
    throw Error("unexpected_endpoint");
  };
  await assert.rejects(publish(c, id, data, api), /lost_response/);
  assert.deepEqual(await publish(c, id, data, api), { status: "review", pr: 5, head });
  assert.equal(posts, 1);
});

test("automatic delivery requires its own approval and resumes after replacing the running service", async (t) => {
  const { proposal, decision, advance, recent } = await import("../work-orders.mjs");
  const { deliveryVersion } = await import("../auto-release.mjs");
  const dir = mkdtempSync(join(tmpdir(), "release-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const owner = "a".repeat(64),
    realm = "b".repeat(64),
    file = join(dir, "access");
  const p = {
    owner: [realm + ":" + owner],
    roles: {},
    routes: { dm: { realm, platform: "feishu", direct: true, allow: ["develop", "pages"] } },
  };
  writeFileSync(file, JSON.stringify(p), { mode: 0o600 });
  const actor = { actor: owner, conversation: owner, realm, platform: "feishu", route: "dm" };
  const c = {
    viewStore: dir,
    stateDir: dir,
    platform: "feishu",
    access: { file, direct: true, realm, route: "dm" },
    development: { repository: "sample/test", revision: "a".repeat(40) },
  };
  const job = {
    draft: "b".repeat(24),
    title: "改善反馈",
    plan: "简明写作",
    tests: "检查例子",
    changes: [{ path: "services/feedback/ai/reply-guide.md", mode: "100644", type: "blob", content: "写作" }],
    diff: "+写作",
  };
  const old = proposal(c, actor, job);
  c.development.delivery = deliveryVersion;
  const next = proposal(c, actor, job);
  assert.notEqual(old.id, next.id);
  assert.throws(() => decision(c, actor, old.id, "approve"));
  assert.equal(decision(c, actor, next.id).order.automatic, true);
  decision(c, actor, next.id, "approve");
  for (const status of ["review", "verified", "shipping", "live"]) {
    await advance(
      c,
      async (cfg, id, data) => {
        assert.equal(id, next.id);
        assert.equal(data.delivery, deliveryVersion);
        return { status, pr: 12, head: "c".repeat(40) };
      },
      true,
    );
    assert.equal(
      recent(c, actor)[0].status === status || recent(c, actor).some((r) => r.id === next.id && r.status === status),
      true,
    );
    if (status === "shipping") c.development.revision = "d".repeat(40);
  }
  assert.equal(decision(c, actor, next.id).status, "live");
  const { workspace } = await import("../workspace.mjs");
  const retry = proposal(c, actor, { ...job, draft: "d".repeat(24) });
  decision(c, actor, retry.id, "approve");
  await advance(c, async () => ({ status: "review" }), true);
  const rejected = { status: "rejected", checks: { review: false, tests: true } };
  let sync = 0;
  await advance(c, async () => rejected, true, {
    notify: async () => {
      assert.equal(decision(c, actor, retry.id).status, "rejected");
      sync++;
      throw Error("no_status_receipt");
    },
  });
  assert.equal(sync, 1);
  assert.equal(decision(c, actor, retry.id).status, "rejected");
  const stale = proposal(c, actor, { ...job, draft: "e".repeat(24) });
  decision(c, actor, stale.id, "approve");
  await advance(c, async () => ({ status: "paused", resume: "verified" }), true);
  workspace(c, (db) => db.prepare("UPDATE orders SET updated=unixepoch()-86401 WHERE id=?").run(stale.id));
  assert.throws(() => decision(c, actor, stale.id, "retry"), /stale_approval/);
  const lost = proposal(c, actor, { ...job, draft: "f".repeat(24) });
  decision(c, actor, lost.id, "approve");
  await advance(c, async () => ({ status: "shipping", merge: "a".repeat(40) }), true);
  c.development.revision = "e".repeat(40);
  let networkCalls = 0;
  await advance(
    c,
    async () => {
      networkCalls++;
      throw Error("offline");
    },
    true,
    {
      recover: async (data) => {
        assert.equal(data.status, "shipping");
        return { status: "rolled_back", shipment: { healthy: true, revision: data.revision } };
      },
    },
  );
  assert.equal(networkCalls, 0);
  assert.equal(decision(c, actor, lost.id).status, "rolled_back");
});
