// Forged deliveries, unrelated owners and private text must never trigger or leave the relay.
import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import worker, { Inbox } from "../edge.mjs";
import { accept, asEvent } from "../connector.mjs";
const env = { SIGNING_KEY: "sample", ORG_ID: "42", ORG_LOGIN: "acme", STREAM_KEY: "key" };
const obj = {
  organization: { id: 42 },
  repository: { id: 13, full_name: "acme/app", owner: { id: 42 } },
  action: "opened",
  pull_request: { number: 4, title: "private subject", body: "private review", head: { sha: "3".repeat(40) } },
};
const id = "fd28ce57-6182-4553-8c32-ab0af5b65232";
function request(data, event = "pull_request", secret = env.SIGNING_KEY) {
  const body = JSON.stringify(data),
    sig = createHmac("sha256", secret).update(body).digest("hex");
  return new Request("https://watch.test/events", {
    method: "POST",
    headers: {
      "x-github-event": event,
      "x-github-delivery": id,
      "x-hub-signature-256": "sha256=" + sig,
      "content-type": "application/json",
    },
    body,
  });
}
test("signed organization events queue only bounded metadata and reject other credentials", async () => {
  const rows = [];
  const cfg = {
    ...env,
    INBOX: {
      idFromName: () => 1,
      get: () => ({
        fetch: async (r) => {
          rows.push(await r.json());
          return new Response(null, { status: 202 });
        },
      }),
    },
  };
  const send = (req) => worker.fetch(req, cfg);
  assert.equal((await send(request(obj, "pull_request", "wrong"))).status, 401);
  assert.equal((await send(request({ ...obj, organization: { id: 7 } }))).status, 403);
  assert.equal(
    (await send(new Request("https://watch.test/stream", { headers: { upgrade: "websocket" } }))).status,
    401,
  );
  assert.equal((await send(request(obj))).status, 202);
  assert.equal(rows.length, 1);
  assert.ok(!JSON.stringify(rows).includes("private"));
  const event = asEvent(rows[0], { organization: "acme", id: 42 });
  assert.equal(event.type, "watch.pull_request.opened");
  assert.equal(event.link, "https://github.com/acme/app/pull/4");
  assert.throws(() => asEvent({ ...rows[0], repo: "other/app" }, { organization: "acme", id: 42 }));
  assert.throws(() => asEvent({ ...rows[0], type: "pull_request.opened" }, { organization: "acme", id: 42 }));
  assert.equal(
    (await send(request({ ...obj, action: "closed", pull_request: { ...obj.pull_request, merged: true } }))).status,
    202,
  );
  assert.equal(rows.at(-1).type, "watch.pull_request.merged");
  assert.equal((await send(request({ hook_id: 7, hook: { config: { secret: "private" } } }, "ping"))).status, 202);
  const ping = asEvent(rows.at(-1), { organization: "acme", id: 42 });
  assert.equal(ping.type, "watch.ping");
  assert.ok(!JSON.stringify(ping).includes("private"));
});
test("a disconnected client can replay pending metadata until the hub acknowledges it", async () => {
  const pending = new Map();
  const storage = {
    put: async (k, v) => pending.set(k, v),
    delete: async (k) => pending.delete(k),
    list: async () => pending,
  };
  const inbox = new Inbox({ storage, getWebSockets: () => [] });
  const data = { id, repo: "acme/app", type: "watch.repository.created" };
  const req = () => new Request("https://internal/push", { method: "POST", body: JSON.stringify(data) });
  await inbox.fetch(req());
  await inbox.fetch(req());
  assert.equal(pending.size, 1);
  let last;
  const ws = {
    send: (t) => {
      if (t !== "wake") last = JSON.parse(t);
    },
  };
  await inbox.webSocketMessage(ws, "next");
  assert.deepEqual(last, data);
  await inbox.webSocketMessage(ws, "next");
  assert.deepEqual(last, data);
  await inbox.webSocketMessage(ws, "ack:" + id);
  assert.equal(pending.size, 0);
});

test("a bad hub receipt, disabled scope or external address never acknowledges delivery", async () => {
  const c = {
    hubUrl: "http://127.0.0.1:3350",
    enabled: true,
    sourceKey: "sample",
    catalog: { organization: "acme", id: 42 },
  };
  const data = { org: 42, id, repo: "acme/app", type: "watch.repository.created", repositoryId: 13 };
  const ok = async (url, { body }) => {
    assert.equal(url.hostname, "127.0.0.1");
    assert.equal(JSON.parse(body).type, "watch.repository.created");
    return Response.json({ event: 5, duplicate: true, routed: [] });
  };
  await assert.rejects(
    accept(c, data, async () => Response.json({})),
    /missing_receipt/,
  );
  await assert.rejects(accept({ ...c, enabled: false }, data, ok), /invalid_target/);
  await assert.rejects(accept({ ...c, hubUrl: "http://elsewhere:3350" }, data, ok), /invalid_target/);
  assert.equal(await accept(c, data, ok), 5);
  await assert.rejects(
    accept(c, data, ok, async () => {
      throw Error("checkpoint_failed");
    }),
    /checkpoint_failed/,
  );
});

test("personal hooks bind the key, repository and owner; only new PRs wake the reconciler", async () => {
  const rows = [];
  const personal = { 73: { owner: 21, repo: "dev/app" } };
  const hooks = {
    73: { ...personal[73], key: "a".repeat(64) },
    74: { owner: 21, repo: "dev/lib", key: "b".repeat(64) },
  };
  const cfg = {
    ...env,
    PERSONAL_HOOKS: JSON.stringify(hooks),
    INBOX: {
      idFromName: () => 1,
      get: () => ({
        fetch: async (req) => {
          rows.push(await req.json());
          return new Response(null, { status: 202 });
        },
      }),
    },
  };
  const repository = { id: 73, full_name: "dev/app", owner: { id: 21 } };
  const pr = { repository, action: "opened", pull_request: obj.pull_request };
  async function status(body, event = "pull_request", secret = hooks[73].key, path = "73") {
    const req = new Request("https://watch.test/events/" + path, request(body, event, secret));
    return (await worker.fetch(req, cfg)).status;
  }
  assert.equal(await status(pr, "pull_request", hooks[74].key), 401);
  assert.equal(await status(pr, "pull_request", env.SIGNING_KEY), 401);
  assert.equal(await status(pr, "pull_request", hooks[73].key, "75"), 404);
  for (const change of [{ id: 74 }, { owner: { id: 45 } }, { full_name: "dev/lib" }])
    assert.equal(await status({ ...pr, repository: { ...repository, ...change } }), 403);
  assert.equal(await status({ hook_id: 8, repository }, "ping"), 204);
  assert.equal(await status(pr, "push"), 204);
  assert.equal(await status({ ...pr, action: "synchronize" }), 204);
  assert.equal(await status({ ...pr, action: "closed" }), 204);
  assert.equal(rows.length, 0);
  assert.equal(await status(pr), 202);
  assert.equal(rows.length, 1);
  assert.ok(!JSON.stringify(rows).includes("private"));
  const catalog = { organization: "acme", id: 42 };
  const item = rows[0];
  const event = asEvent(item, catalog, personal);
  assert.equal(event.type, "watch.pull_request.opened");
  assert.equal(event.link, "https://github.com/dev/app/pull/4");
  assert.equal(asEvent({ ...item, id: crypto.randomUUID() }, catalog, personal).id, event.id);
  assert.throws(() => asEvent(item, catalog));
  for (const change of [
    { repo: "dev/lib" },
    { repositoryId: 74 },
    { owner: 42 },
    { type: "watch.push.updated" },
    { number: undefined },
  ])
    assert.throws(() => asEvent({ ...item, ...change }, catalog, personal));
});

test("only opted-in repositories can signal bug changes, without issue text or extra PR notifications", async () => {
  const hook = { owner: 21, repo: "dev/app", key: "b".repeat(64), bugBase: "main" };
  const rows = [];
  const cfg = {
    ...env,
    PERSONAL_HOOKS: JSON.stringify({ 73: hook }),
    INBOX: {
      idFromName: () => 1,
      get: () => ({
        fetch: async (r) => {
          rows.push(await r.json());
          return new Response(null, { status: 202 });
        },
      }),
    },
  };
  const repository = { id: 73, full_name: hook.repo, owner: { id: 21 } };
  const send = async (event, body) =>
    (
      await worker.fetch(
        new Request("https://watch.test/events/73", request({ repository, ...body }, event, hook.key)),
        cfg,
      )
    ).status;
  assert.equal(await send("issues", { action: "closed", issue: { number: 3, title: "private" } }), 202);
  assert.deepEqual(rows.at(-1).bug, { issues: [3] });
  assert.equal(
    await send("pull_request", { action: "opened", pull_request: { ...obj.pull_request, body: "fixes #3 private" } }),
    202,
  );
  assert.equal(rows.at(-1).type, "watch.pull_request.opened");
  assert.deepEqual(rows.at(-1).bug.issues, [3]);
  assert.equal(await send("pull_request_review", { action: "submitted", pull_request: obj.pull_request }), 202);
  assert.equal(rows.at(-1).bug.pr, 4);
  assert.equal(await send("check_suite", { action: "completed", check_suite: { head_sha: "a".repeat(40) } }), 202);
  assert.equal(rows.at(-1).bug.sha, "a".repeat(40));
  assert.equal(await send("push", { ref: "refs/heads/not-main", commits: [{ message: "fix: #3" }] }), 204);
  assert.equal(await send("push", { ref: "refs/heads/main", commits: [{ message: "fix: #3 private" }] }), 202);
  assert.deepEqual(rows.at(-1).bug.issues, [3]);
  assert.equal(await send("push", { ref: "refs/heads/main", commits: [{ message: "chores" }] }), 204);
  assert.ok(!JSON.stringify(rows).includes("private"));
});

test("a GitHub bug event cannot select a different recipient or cause cross-owner access", async () => {
  const { bugTarget } = await import("../connector.mjs");
  const item = { repositoryId: 73, owner: 21, repo: "dev/app", id };
  const personal = { 73: { owner: 21, repo: "dev/app", bugConfig: "/configured/path" } };
  assert.equal(bugTarget({ ...item, bugConfig: "/untrusted" }, personal), "/configured/path");
  for (const v of [{ repositoryId: 74 }, { org: 21 }, { owner: 45 }, { repo: "dev/lib" }])
    assert.throws(() => bugTarget({ ...item, ...v }, personal));
});

test("a repository supplement forwards bug metadata only, never a second general PR notification", async () => {
  const r = { id: 89, full_name: "acme/code", owner: { id: 42 } };
  const out = [];
  const cfg = {
    ...env,
    BUG_REPOSITORIES: JSON.stringify({ 89: { repo: r.full_name, owner: 42, base: "main", key: "c".repeat(64) } }),
    INBOX: {
      idFromName: () => 1,
      get: () => ({
        fetch: async (req) => {
          out.push(await req.json());
          return new Response(null, { status: 202 });
        },
      }),
    },
  };
  const send = (repo, key) =>
    worker.fetch(
      new Request(
        "https://watch.test/events/89",
        request(
          {
            repository: repo,
            action: "opened",
            pull_request: { number: 12, head: { ref: "bug-feedback/3" }, title: "private" },
          },
          "pull_request",
          key,
        ),
      ),
      cfg,
    );
  assert.equal((await send(r, "c".repeat(64))).status, 202);
  assert.equal(out[0].type, "watch.bug.changed");
  assert.deepEqual(out[0].bug, { pr: 12, issues: [3] });
  assert.ok(!JSON.stringify(out).includes("private"));
  assert.equal((await send(r, "z".repeat(64))).status, 401);
  assert.equal((await send({ ...r, full_name: "acme/other" }, "c".repeat(64))).status, 403);
});
