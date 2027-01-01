// Replayed events must never double-file or publish the private conversation.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { capture, clean } from "../../../../platforms/core/review-feed.mjs";
import { store, follow } from "../review.mjs";
import { accept, judge, prune } from "../realtime.mjs";
const now = Date.now();
const input = (id, actor = "one", scope = "room") => ({
  id,
  actor,
  scope,
  at: now,
  platform: "feishu",
  event: "receive",
  text: "没懂，之前为什么能查？private@example.com",
  rights: ["statistics"],
});
const result = {
  verdict: "confirmed",
  kind: "capability",
  scenario: "statistics",
  reason: "false_refusal",
  evidence: "private@example.com",
  existing: 0,
};
test("private hook captures approved platform events without credentials or robot echoes", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "hook-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const platform of ["feishu", "slack", "wecom"]) {
    const c = { platform, reviewHook: dir, access: { route: platform } };
    await capture(c, {
      ...input(platform),
      event: "send",
      token: "secret1",
      body: {
        password: "secret2",
        error: "Bearer secret3",
        text: "sk-abcdefabcdefghij",
        url: "https://host/a?key=secret4",
      },
    });
    await capture(c, { ...input(platform), bot: true });
  }
  assert.equal(readdirSync(dir).length, 3);
  for (const file of readdirSync(dir)) assert.doesNotMatch(readFileSync(join(dir, file), "utf8"), /secret|abcdef/);
  assert.equal(clean("普通的说明"), "普通的说明");
});
test("only explicit confirmation can publish, with bounded context and a 30 day cutoff", async () => {
  const db = store(":memory:");
  accept(db, input("a"));
  accept(db, input("b", "someone"));
  accept(db, input("c", "one", "other"));
  accept(db, input("d"));
  accept(db, { ...input("d"), event: "tool", tool: "get_operations_stats", result: "denied", out: "access_denied" });
  await judge(db, async (context) => {
    if (context.current.id === "d")
      assert.deepEqual(
        context.previous.map((x) => x.id),
        ["a"],
      );
    return { ...result, verdict: "correct_refusal" };
  });
  assert.equal(db.prepare("SELECT count(*) n FROM cases").get().n, 0);
  prune(db, now + 31 * 86400000);
  assert.equal(db.prepare("SELECT count(*) n FROM review_stream").get().n, 0);
});
test("two people, replay, concurrent reviewers, publish recovery and private fields", async () => {
  const db = store(":memory:");
  let created = 0,
    patched = 0,
    body = "",
    fail = true;
  const api = async (method, path, payload) => {
    if (method === "GET")
      return path.includes("search") ? { items: [], total_count: 0 } : { number: 10, state: "open", body };
    assert.doesNotMatch(JSON.stringify(payload), /private@|没懂|secret/);
    if (method === "POST") {
      created++;
      body = payload.body;
      return { number: 10, state: "open", body };
    }
    if (fail) {
      fail = false;
      throw Error("offline");
    }
    patched++;
    body = payload.body;
    return { number: 10, state: "open", body };
  };
  const add = async (id, actor) => {
    accept(db, input(id, actor));
    accept(db, { ...input(id, actor), event: "send", text: "不能查询", result: "ok" });
    await judge(db, async () => result);
  };
  await add("a", "one");
  await Promise.all([follow(db, api), follow(db, api)]);
  assert.equal(created, 1);
  await add("a", "one");
  await add("b", "two");
  await assert.rejects(follow(db, api));
  await follow(db, api);
  await follow(db, api);
  assert.equal(created, 1);
  assert.equal(patched, 1);
  assert.match(body, /2 次/);
  assert.match(body, /2 人/);
});
test("semantic matches get an idempotent evidence comment, leaving the author's text alone", async () => {
  const db = store(":memory:");
  let note,
    writes = 0;
  const api = async (method, path, data) => {
    if (method === "GET" && path.endsWith("/comments/98")) return note;
    if (method === "GET" && path.endsWith("/comments")) return note ? [note] : [];
    if (method === "GET" && path.endsWith("/42")) return { number: 42, state: "open", body: "reported independently" };
    assert.ok(path.endsWith("/42/comments") || path.endsWith("/comments/98"));
    writes++;
    note = { id: 98, body: data.body };
    return note;
  };
  for (const id of ["first", "second"]) {
    accept(db, input(id));
    accept(db, { ...input(id), event: "send", text: "无法查询", result: "ok" });
    await judge(db, async () => ({ ...result, existing: 42 }));
    await follow(db, api);
    await follow(db, api);
  }
  assert.equal(writes, 2);
  assert.match(note.body, /2 次/);
  assert.match(note.body, /1 人/);
});
test("production notification observer replays one receipt once, never posts or stores target credentials", async () => {
  const { observeDeliveries } = await import("../review-deliveries.mjs");
  const db = store(":memory:");
  const read = async ({ sql }) => {
    assert.match(sql, /SELECT/);
    assert.doesNotMatch(sql, /INSERT|UPDATE/);
    return {
      complete: true,
      rows: [
        {
          id: "001",
          task_id: "task",
          channel: "wechat_work",
          status: "failed",
          created_at: new Date(now).toISOString(),
          error_message: "https://secret.example?key=token123",
          message: "投递失败",
        },
      ],
    };
  };
  await observeDeliveries(db, read);
  await observeDeliveries(db, read);
  const rows = db.prepare("SELECT data FROM review_stream").all();
  assert.equal(rows.length, 1);
  assert.equal(JSON.parse(rows[0].data).result, "failed");
  assert.doesNotMatch(rows[0].data, /token123/);
});
test("successful preview is not a failed tool and a policy refusal cannot be overruled by a model label", async () => {
  const db = store(":memory:");
  for (const [id, outcome] of [
    ["draft", "ok"],
    ["protected", "denied"],
  ]) {
    accept(db, input(id));
    accept(db, { ...input(id), event: "tool", tool: "create_invitations", result: outcome });
    await judge(db, async () => ({ ...result, reason: id === "draft" ? "tool_failure" : "false_refusal" }));
  }
  assert.equal(db.prepare("SELECT count(*) n FROM cases").get().n, 0);
});
test("Feishu and Slack bind replies and tools to the admitted conversation and lose access on revocation", async (t) => {
  const { DatabaseSync } = await import("node:sqlite");
  const { writeFileSync } = await import("node:fs");
  const { ingest, authorized } = await import("../review-source.mjs");
  const { conversation } = await import("../realtime.mjs");
  const { hash } = await import("../../../../platforms/core/rbac.mjs");
  const dir = mkdtempSync(join(tmpdir(), "review-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cfg = { feed: dir, file: join(dir, "policy"), hub: join(dir, "hub"), inboxes: [] };
  const save = (file, obj) => writeFileSync(file, JSON.stringify(obj), { mode: 0o600 });
  const h = new DatabaseSync(cfg.hub);
  h.exec(
    "CREATE TABLE events(id,subject,source,type);CREATE TABLE run_events(run_id,event_id);CREATE TABLE cards(id,rule,run_id)",
  );
  const owner = {
    realm: hash("org"),
    platform: "feishu",
    actor: hash("user"),
    route: "private",
    conversation: hash("user"),
  };
  const p = {
    owner: [owner.realm + ":" + owner.actor],
    routes: { private: { ...owner, direct: true, only: owner.actor, allow: ["review", "jobs", "audit"] } },
    roles: {},
    jobs: { review: { enabled: true, creator: owner, actions: ["review"] } },
  };
  const d = new DatabaseSync(join(dir, "feedback.sqlite"));
  d.exec("create table feedback(id,envelope,hub_event)");
  const db = store(":memory:");
  for (const platform of ["feishu", "slack"]) {
    const room = hash(platform + "chat"),
      id = hash(platform);
    const c = {
      platform,
      rule: platform,
      reviewHook: dir,
      slack: platform === "slack",
      stateDir: dir,
      access: { file: cfg.file, realm: hash(platform), route: platform, source: platform },
    };
    p.routes[platform] = { realm: c.access.realm, platform, conversation: room, allow: ["chat"] };
    const path = join(dir, platform);
    cfg.inboxes.push(path);
    save(path, c);
    save(cfg.file, p);
    d.prepare("INSERT INTO feedback VALUES(?,?,?)").run(
      id,
      JSON.stringify({
        source: {
          conversationId: room,
          actorKey: platform === "slack" ? undefined : hash("member"),
          actorId: "member",
        },
      }),
      platform,
    );
    h.prepare("INSERT INTO events VALUES(?,?,?,?)").run(platform, room, platform, platform + ".feedback");
    h.prepare("INSERT INTO run_events VALUES(?,?)").run(platform, platform);
    h.prepare("INSERT INTO cards VALUES(?,?,?)").run(platform, platform, platform);
    await capture(c, { id, event: "receive", text: "同一轮" });
    await capture(c, { id, event: "tool", tool: "read_request", result: "ok", out: "checked" });
    await capture(c, { card: platform, event: "send", text: "已完成", result: "ok" });
    ingest(cfg, db);
    const x = conversation(db, hash(id));
    assert.ok(authorized(cfg, x));
    assert.equal(x.sent[0].text, "已完成");
    assert.equal(x.tools[0].out, "checked");
    p.routes[platform].disabled = ["chat"];
    save(cfg.file, p);
    assert.equal(authorized(cfg, x), false);
  }
  d.close();
  h.close();
  db.close();
});
