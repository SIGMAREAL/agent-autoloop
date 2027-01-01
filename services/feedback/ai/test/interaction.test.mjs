// Retrying a preview or opening its URL must never authorize a write or expose the widget credential.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { generateKeyPairSync } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { hash } from "../../../../platforms/core/rbac.mjs";
import { service } from "../../../maozai-ops/service.mjs";
import { gateway } from "../remote.mjs";
import { once } from "node:events";

async function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), "mcp-ui-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const file = join(dir, "roles"),
    config = join(dir, "cfg"),
    actor = hash("person"),
    realm = hash("company"),
    subject = realm + ":" + actor;
  const cfg = {
    platform: "feishu",
    grants: ["receive", "send", "feedback", "pages", "issues"],
    stateDir: dir,
    repo: "example/product",
    issueRoutes: { assistant: "example/assistant" },
    allowedConversations: [actor],
    access: { file, route: "private", realm, direct: true },
    viewStore: dir,
    businessFile: join(dir, "svc"),
    integrations: { posthog: { readKeyFile: join(dir, "reader"), writeKeyFile: join(dir, "writer") } },
    mcpGrantFile: join(dir, "oauth"),
  };
  function write(name, data) {
    writeFileSync(name, JSON.stringify(data), { mode: 0o600 });
  }
  const save = (disabled = []) =>
    write(file, {
      owner: [subject],
      roles: {},
      routes: {
        private: {
          platform: "feishu",
          realm,
          direct: true,
          only: actor,
          allow: ["chat", "pages", "invite", "business", "issues", "posthog_analytics", "posthog_cohorts"],
          disabled,
        },
      },
    });
  save();
  write(config, cfg);
  for (const name of ["reader", "writer"]) writeFileSync(join(dir, name), name, { mode: 0o600 });
  const origin = "https://mcp.example.test";
  write(cfg.businessFile, {
    origin: "https://backend.invalid",
    privateKey: generateKeyPairSync("ed25519").privateKey.export({ format: "pem", type: "pkcs8" }),
    catalog: [
      { method: "POST", path: "/v1/codes", action: "invitations.create" },
      { method: "PUT", path: "/v1/products/{id}", action: "products.update" },
    ],
  });
  const { app, db } = gateway({ config, db: cfg.mcpGrantFile, origin, subject });
  const token = hash("fixture"),
    alt = hash("other");
  for (const key of [token, alt])
    db.prepare("INSERT INTO credentials VALUES('access',?,?,?,unixepoch()+3600,1)").run(
      hash(key),
      "client",
      JSON.stringify({ subject, family: hash("grant" + key), target: origin + "/mcp" }),
    );
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const real = globalThis.fetch,
    calls = [];
  const cohort = { id: 7, name: "旧名称" };
  globalThis.fetch = async (url, init) => {
    if (String(url) === "https://us.posthog.com/api/projects/783473/cohorts/7/") {
      if (init.method === "PATCH") {
        Object.assign(cohort, JSON.parse(init.body));
        calls.push(cohort.name);
      }
      return Response.json(cohort);
    }
    assert.ok(String(url).startsWith("https://backend.invalid/v1/"));
    calls.push(JSON.parse(init.body));
    const body = calls.at(-1);
    return Response.json(
      body.note === "bad receipt"
        ? { codes: [{ code: "SAMPLE", maxUses: 1 }] }
        : body.count
          ? { codes: [{ code: "SAMPLE", maxUses: body.maxUses }] }
          : { ok: true, id: 1 },
    );
  };
  t.after(() => {
    globalThis.fetch = real;
    server.close();
    db.close();
  });
  async function rpc(method, params, key = token) {
    const res = await real("http://127.0.0.1:" + server.address().port + "/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        accept: "application/json, text/event-stream",
        Authorization: "Bearer " + key,
      },
      body: JSON.stringify({ jsonrpc: "2.0", method, params, id: 1 }),
    });
    assert.equal(res.status, 200);
    return (await res.json()).result;
  }
  const call = (name, args, thread = "A", key) =>
    rpc("tools/call", { name, arguments: args, _meta: { "openai/session": thread } }, key);
  const invite = (note = "德邻乌托邦") =>
    call("create_invitations", { count: 1, maxUses: 50, note, batchLabel: "新春", prefix: "df" });
  const web = service({ ai: cfg, controlFiles: [config], chats: [] }, dir, { login: {}, member: () => false });
  return { dir, file, db, web, call, invite, rpc, calls, save, alt };
}
test("OAuth chat renders real fields, keeps secrets out of text and reuses the same request", async (t) => {
  const { invite, rpc, call, calls, alt, file } = await setup(t);
  const { tools } = await rpc("tools/list", {});
  const app = tools.find((i) => i.name === "operate");
  assert.deepEqual(app._meta.ui.visibility, ["app"]);
  const uri = tools.find((i) => i.name === "create_invitations")._meta.ui.resourceUri;
  assert.match((await rpc("resources/read", { uri })).contents[0].text, /ui\/notifications\/tool-result/);
  const result = await invite(),
    text = result.content[0].text,
    op = result._meta.operation;
  for (const s of ["德邻乌托邦", "备注", "50", "DF", "新春", "https://"]) assert.ok(text.includes(s));
  assert.doesNotMatch(text, /a2ui:|uiCards|Decision|\{"|确认操作/);
  assert.ok(!text.includes(op.rev));
  assert.equal(op.id, (await invite())._meta.operation.id);
  const args = { id: op.id, rev: op.rev, op: "confirm" };
  assert.ok((await call("operate", args, "other")).isError);
  assert.ok((await call("operate", args, "A", alt)).isError);
  assert.ok((await call("operate", { ...args, rev: "a".repeat(32) })).isError);
  assert.equal(calls.length, 0);
  const responses = await Promise.all([call("operate", args), call("operate", args)]);
  assert.ok(responses.some((r) => r.content[0].text.includes("SAMPLE")));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].note, "德邻乌托邦");
  assert.match((await call("operation_status", { id: op.id })).content[0].text, /SAMPLE/);
  assert.equal(calls.length, 1);
  const audit = readFileSync(file + ".audit", "utf8");
  assert.ok(audit.includes("pending") && audit.includes("complete"));
  assert.doesNotMatch(audit, /德邻乌托邦|SAMPLE/);
});
test("web authorization is one use, bound to one operation and dies with its OAuth grant", async (t) => {
  const { web, invite, call, calls, save, db } = await setup(t);
  const { id, rev } = (await invite())._meta.operation;
  const { id: other } = (await invite("其他"))._meta.operation;
  const { launch } = (await call("operate", { id, rev, op: "open" }))._meta;
  const exchange = { op: "exchange", id, edits: { launch } };
  await assert.rejects(web({ op: "view", id }));
  await assert.rejects(web({ ...exchange, id: other }));
  const { operationSession } = await web(exchange);
  assert.ok(operationSession);
  await assert.rejects(web(exchange));
  const get = (target = id) => web({ op: "view", id: target, operationSession });
  assert.equal((await get()).data.control, true);
  await assert.rejects(get(other));
  const answer = (edits) => web({ op: "answer", id, operationSession, edits });
  await answer({ op: "preview", rev, body: { note: "已改", count: 1, maxUses: 10 } });
  assert.ok((await call("operate", { op: "confirm", rev, id })).isError);
  const updated = await call("operation_status", { id });
  assert.match(updated.content[0].text, /已改/);
  const approve = { id, rev: updated._meta.operation.rev, op: "confirm" };
  save(["invite"]);
  await assert.rejects(answer({ op: "confirm", rev: approve.rev }));
  assert.ok((await call("operate", approve)).isError);
  save();
  db.exec("delete from credentials");
  await assert.rejects(get());
  assert.equal(calls.length, 0);
});
test("a refreshed client can discover the separate browser approval as a model-visible write", async (t) => {
  const { rpc } = await setup(t);
  const { tools } = await rpc("tools/list", {});
  const pair = tools.find((tool) => tool.name === "pair_browser");
  assert.equal(pair.annotations.readOnlyHint, false);
  assert.deepEqual(pair.inputSchema.required, ["code"]);
  assert.ok(!pair._meta?.ui?.visibility || pair._meta.ui.visibility.includes("model"));
});

test("a plain Dot link pairs once, resumes after closing the page and never confirms on open", async (t) => {
  const { web, call, invite, calls, alt, db, save } = await setup(t);
  const message = await invite();
  const id = message.content[0].text.match(/\/v\/([a-f0-9]{64})\)/)[1];
  const rev = message._meta.operation.rev;
  const view = (device, target = id) => web({ op: "view", id: target, device });
  await assert.rejects(view(), { status: 428 });
  const {
    pair,
    data: { code },
  } = await web({ op: "pair", id });
  assert.match(code, /^[A-Z2-9]{5}-[A-Z2-9]{5}$/);
  const poll = () => web({ op: "pair_poll", id, pair });
  assert.equal((await poll()).status, 202);
  assert.ok((await call("pair_browser", { code }, "B")).isError);
  assert.ok((await call("pair_browser", { code }, "A", alt)).isError);
  assert.equal((await poll()).status, 202);
  assert.ok(!(await call("pair_browser", { code })).isError);
  await assert.rejects(web({ op: "pair_poll", id, pair: "e".repeat(64) }));
  const { device } = await web({ op: "pair", id, pair });
  assert.ok(device);
  await assert.rejects(poll());
  assert.ok((await call("pair_browser", { code })).isError);
  assert.match(JSON.stringify((await view(device)).data), /德邻乌托邦/);
  const next = (await invite("第二场"))._meta.operation;
  assert.match(JSON.stringify((await view(device, next.id)).data), /第二场/);
  const other = (await call("create_invitations", { count: 1, maxUses: 5 }, "A", alt))._meta.operation;
  await assert.rejects(view(device, other.id));
  await assert.rejects(view());
  const confirm = { op: "answer", id, edits: { op: "confirm", rev } };
  await assert.rejects(web(confirm));
  save(["invite"]);
  await assert.rejects(web({ ...confirm, device }));
  save();
  assert.equal(calls.length, 0);
  assert.match(JSON.stringify((await web({ ...confirm, device })).data), /SAMPLE/);
  await assert.rejects(web({ ...confirm, device }));
  assert.equal(calls.length, 1);
  db.exec("delete from credentials");
  await assert.rejects(view(device));
});
test("no session metadata still requires a live browser code, and logout invalidates the device", async (t) => {
  const { call, web, dir, calls } = await setup(t);
  const { id } = (await call("create_invitations", { count: 1, maxUses: 50, requestKey: "abc-request-3" }, null))._meta
    .operation;
  const initial = await web({ op: "pair", id });
  const sql = new DatabaseSync(join(dir, "controls.sqlite"));
  sql.exec("update dot_pairs set expires=0");
  sql.close();
  await assert.rejects(web({ op: "pair_poll", id, pair: initial.pair }), { status: 410 });
  assert.ok((await call("pair_browser", { code: initial.data.code }, null)).isError);
  const {
    pair,
    data: { code },
  } = await web({ op: "pair", id });
  assert.ok(!(await call("pair_browser", { code }, null)).isError);
  const { device } = await web({ op: "pair_poll", id, pair });
  assert.equal((await web({ op: "view", id, device })).status, 200);
  await web({ op: "logout", id, device });
  await assert.rejects(web({ op: "view", id, device }), { status: 428 });
  assert.equal(calls.length, 0);
});
test("cancellation, expiry and invalid receipts never report success or resend", async (t) => {
  const { call, dir, invite, calls } = await setup(t);
  const act = (o, op) => call("operate", { id: o.id, rev: o.rev, op });
  const a = (await invite())._meta.operation;
  assert.match((await act(a, "cancel")).content[0].text, /已取消/);
  assert.ok((await act(a, "confirm")).isError);
  const b = (await invite("另一批"))._meta.operation;
  const db = new DatabaseSync(join(dir, "controls.sqlite"));
  db.prepare("update controls set data=json_set(data,'$.expires',0) where id=?").run(b.id);
  db.close();
  assert.ok((await act(b, "confirm")).isError);
  assert.equal(calls.length, 0);
  const bad = (await invite("bad receipt"))._meta.operation;
  assert.equal((await act(bad, "confirm"))._meta.operation.status, "uncertain");
  await act(bad, "confirm");
  assert.equal(calls.length, 1);
});
test("administrative writes share the authorization and receipt path", async (t) => {
  const { call, calls } = await setup(t);
  const result = await call("business_operation", {
    action: "products.update",
    id: "p1",
    body: { name: "春日", enabled: false },
  });
  assert.ok(result._meta?.operation, result.content[0].text);
  const { id, rev } = result._meta.operation;
  assert.match(result.content[0].text, /春日/);
  assert.equal(calls.length, 0);
  assert.equal((await call("operate", { op: "confirm", id, rev }))._meta.operation.status, "complete");
  assert.deepEqual(calls, [{ name: "春日", enabled: false }]);
});

test("retries keep one receipt while a new request can use identical settings", async (t) => {
  const { call, invite, calls } = await setup(t);
  const args = { count: 1, maxUses: 50, note: "示例", requestKey: "request-P100" };
  const a = (await call("create_invitations", args))._meta.operation;
  await call("operate", { id: a.id, rev: a.rev, op: "confirm" });
  assert.equal((await call("create_invitations", args))._meta.operation.status, "complete");
  const b = (await call("create_invitations", { ...args, requestKey: "request-P101" }))._meta.operation;
  assert.notEqual(a.id, b.id);
  assert.equal(b.status, "pending");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].requestKey, undefined);
  assert.ok((await call("create_invitations", { ...args, maxUses: 999 })).isError);
  const c = (await invite())._meta.operation;
  await call("operate", { id: c.id, rev: c.rev, op: "cancel" });
  assert.notEqual(c.id, (await invite())._meta.operation.id);
});
test("a text client sees the PR author, status, title and link, without internal card IDs", async (t) => {
  const { readableCards } = await import("../../../../platforms/core/interaction.mjs");
  const { pullRequestViews, saveView } = await import("@agent-autoloop/a2ui");
  const dir = mkdtempSync(join(tmpdir(), "cards-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const [view] = pullRequestViews({
    complete: true,
    repositories: [
      {
        repository: "org/repo",
        complete: true,
        pullRequests: [{ title: "调整表格", number: 30, author: "creator", draft: true }],
      },
    ],
  });
  const summary = readableCards({ uiCards: [{ text: saveView(dir, view) }] }, dir);
  for (const s of ["调整表格", "creator", "草稿", "https://github.com/org/repo/pull/30"])
    assert.ok(summary.includes(s));
  assert.doesNotMatch(summary, /a2ui:/);
});
test("a paired browser can re-preview an expired rehearsal and read the next link without issuing codes", async (t) => {
  const { call, web, calls, dir } = await setup(t);
  const draft = { count: 1, maxUses: 50, note: "示例备注" };
  const preview = async (body) =>
    (await call("invitation_workspace", { mode: "rehearsal", draft: body }))._meta.operation;
  const { id, rev } = await preview(draft);
  const db = new DatabaseSync(join(dir, "controls.sqlite"));
  db.prepare("update controls set data=json_set(data,'$.expires',0) where id=?").run(id);
  db.close();
  const { pair, data } = await web({ op: "pair", id });
  assert.ok(!(await call("pair_browser", { code: data.code })).isError);
  const { device } = await web({ op: "pair_poll", id, pair });
  const read = async (id) => JSON.stringify((await web({ op: "view", id, device })).data);
  const expired = await read(id);
  assert.match(expired, /示例备注/);
  assert.match(expired, /expired/);
  const result = await web({ op: "answer", id, device, edits: { op: "preview", rev, body: draft } });
  assert.match(JSON.stringify(result.data), /pending/);
  const next = await preview({ ...draft, note: "第二份草稿" });
  assert.notEqual(next.id, id);
  assert.match(await read(next.id), /第二份草稿/);
  assert.equal(calls.length, 0);
});

test("a rehearsal has an isolated receipt, can never submit production calls and has no private batch list", async (t) => {
  const { call, web, calls } = await setup(t);
  const { id, rev } = (
    await call("invitation_workspace", { mode: "rehearsal", draft: { count: 1, maxUses: 50, note: "试填" } })
  )._meta.operation;
  const receipt = await call("operate", { id, rev, op: "confirm" });
  assert.match(receipt.content[0].text, /测试/);
  assert.match(receipt.content[0].text, /50/);
  const { launch } = (await call("operate", { id, rev: receipt._meta.operation.rev, op: "open" }))._meta;
  const { operationSession } = await web({ id, op: "exchange", edits: { launch } });
  const result = await web({ op: "view", id, operationSession });
  assert.doesNotMatch(JSON.stringify(result.data), /"history"/);
  assert.equal(calls.length, 0);
});

test("remote evidence reaches the authorized reviewer, a repeated complaint links the same regression and emotion alone stays private", async (t) => {
  const { call, file, dir } = await setup(t);
  const { store } = await import("../review.mjs");
  const { ingest, authorized } = await import("../review-source.mjs");
  const { judge } = await import("../realtime.mjs");
  const path = join(dir, "cfg"),
    config = JSON.parse(readFileSync(path, "utf8"));
  const p = JSON.parse(readFileSync(file, "utf8")),
    route = p.routes.private;
  const r = {
    actor: route.only,
    conversation: route.only,
    platform: route.platform,
    realm: route.realm,
    route: "private",
  };
  p.jobs = { review: { enabled: true, creator: r, actions: ["review"] } };
  route.allow.push("review", "jobs", "audit");
  writeFileSync(file, JSON.stringify(p));
  writeFileSync(path, JSON.stringify({ ...config, reviewHook: dir }));
  const cfg = { file, feed: dir, inboxes: [path], hub: join(dir, "hub") };
  const h = new DatabaseSync(cfg.hub);
  h.exec(
    "CREATE TABLE events(id,subject,source,type);CREATE TABLE run_events(run_id,event_id);CREATE TABLE cards(id,rule,run_id)",
  );
  const db = store(":memory:");
  t.after(() => {
    h.close();
    db.close();
  });
  const evaluate = async ({ current }) => {
    assert.equal(current.client, "oauth");
    assert.ok(!current.text.includes("https://"));
    if (current.text === "真烦") return { verdict: "uncertain" };
    return {
      verdict: "confirmed",
      scenario: "invitations",
      kind: "failed",
      reason: "wrong_scope",
      evidence: "确认时跳转要求重复登录",
      existing: 76,
    };
  };
  for (const [i, text] of [
    "已经授权，创建时仍显示内部标识，点击确认又跳去登录 https://example.test",
    "重复登录仍然无法确认",
    "真烦",
  ].entries()) {
    await call("open_request", { key: "report-case-" + i, text });
    ingest(cfg, db);
    await judge(db, evaluate, { authorized: (e) => authorized(cfg, e) });
  }
  assert.deepEqual(
    db
      .prepare("select issue from review_related")
      .all()
      .map((r) => r.issue),
    [76],
  );
  assert.equal(db.prepare("select count(*) n from review_hits").get().n, 2);
});

test("without a conversation ID a retry cannot mint a second approval and the original component can recover its receipt", async (t) => {
  const { call, calls } = await setup(t);
  const args = { count: 1, maxUses: 50, requestKey: "unique-remote-731" };
  const first = await call("create_invitations", args, null);
  const { id, rev } = first._meta.operation;
  const retry = await call("create_invitations", args, null);
  assert.ok(retry.isError);
  await call("operate", { id, rev, op: "confirm" }, null);
  assert.ok((await call("operation_status", { id }, null)).isError);
  assert.ok((await call("operate", { id, rev: "b".repeat(32), op: "refresh" }, null)).isError);
  const receipt = await call("operate", { id, rev, op: "refresh" }, null);
  assert.match(receipt.content[0].text, /SAMPLE/);
  assert.ok((await call("create_invitations", args, null)).isError);
  assert.equal(calls.length, 1);
});

test("PostHog previews keep exact fields through remote canonicalization and a single widget confirmation", async (t) => {
  const { call, calls } = await setup(t);
  const preview = await call("service_change", {
    action: "posthog.cohorts",
    id: "7",
    changes: { name: "新的名称", description: "原始说明" },
    requestKey: "service-1",
  });
  assert.match(preview.content[0].text, /新的名称/);
  assert.match(preview.content[0].text, /旧名称/);
  assert.match(preview.content[0].text, /https:/);
  const { id, rev } = preview._meta.operation;
  assert.deepEqual(calls, []);
  const done = await call("operate", { op: "confirm", id, rev });
  assert.equal(done._meta.operation.status, "complete");
  assert.deepEqual(calls, ["新的名称"]);
});
