// Prevent an unpaired client, forged delivery, stale role or reused code reaching owner tools.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { once } from "node:events";
import { hash } from "../../../../platforms/core/rbac.mjs";
import edge from "../remote-edge.mjs";
import { relay } from "../remote-relay.mjs";
import { gateway, approve } from "../remote.mjs";

const redirect_uri = "https://chatgpt.com/connector/oauth/test";
test("web pairing, PKCE, discovery, private tool invocation, live denial and revocation", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "remote-mcp-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const actor = hash("owner"),
    realm = hash("tenant"),
    file = join(dir, "policy"),
    config = join(dir, "ai.json");
  const policy = {
    owner: [realm + ":" + actor],
    roles: {},
    routes: { private: { platform: "feishu", direct: true, only: actor, allow: ["chat", "self", "business"], realm } },
  };
  const save = () => writeFileSync(file, JSON.stringify(policy), { mode: 0o600 });
  save();
  writeFileSync(
    config,
    JSON.stringify({
      platform: "feishu",
      grants: ["receive", "send", "feedback"],
      stateDir: dir,
      repo: "example/project",
      allowedConversations: [actor],
      access: { file, route: "private", direct: true, realm },
    }),
    { mode: 0o600 },
  );
  const settings = { origin: "https://example.test", config, db: join(dir, "oauth.db"), subject: realm + ":" + actor };
  const { app, db } = gateway(settings);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    db.close();
  });
  const proxy = relay(server.address().port);
  const env = {
    ORIGIN: settings.origin,
    CONNECTOR: "test",
    BRIDGE: {
      idFromName: (id) => id,
      get: () => ({ fetch: async (_, request) => Response.json(await proxy(JSON.parse(request.body))) }),
    },
  };
  const get = (path, opts = {}) => {
    const req = new Request(settings.origin + path, opts);
    if (req.body) req.headers.set("content-length", String(Buffer.byteLength(String(opts.body))));
    return edge.fetch(req, env);
  };
  assert.equal((await get("/bridge", { headers: { upgrade: "websocket" } })).status, 403);
  assert.equal((await get("/other")).status, 404);
  await assert.rejects(proxy({ target: "//untrusted.invalid/" }), /invalid_path/);
  const json = (path, obj, headers = {}) =>
    get(path, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(obj),
    });
  const rpc = (token, method, params = {}) =>
    json(
      "/mcp",
      { jsonrpc: "2.0", id: 1, method, params },
      { accept: "application/json, text/event-stream", authorization: "Bearer " + token },
    );
  assert.equal((await rpc("fake", "tools/list")).status, 401);
  assert.equal((await json("/register", { redirect_uris: ["https://evil.invalid/"] })).status, 400);
  const { client_id } = await (
    await json("/register", { redirect_uris: [redirect_uri], token_endpoint_auth_method: "none" })
  ).json();
  assert.ok(client_id);
  const verifier = "x".repeat(60);
  const resource = settings.origin + "/mcp";
  const params = new URLSearchParams({
    response_type: "code",
    client_id,
    redirect_uri,
    state: "my-random-state",
    code_challenge_method: "S256",
    code_challenge: Buffer.from(hash(verifier), "hex").toString("base64url"),
    resource,
  });
  const page = await get("/authorize?" + params);
  assert.equal(page.headers.get("referrer-policy"), "strict-origin");
  const html = await page.text();
  const pair = html.match(/<code>([a-f0-9]+)<\/code>/)?.[1];
  assert.ok(pair, html);
  const cookie = page.headers.get("set-cookie").split(";")[0];
  const finish = () => get("/finish", { method: "POST", headers: { origin: settings.origin, cookie } });
  assert.equal((await finish()).status, 403);
  approve(db, pair);
  assert.equal((await get("/finish", { method: "POST", headers: { origin: "null", cookie } })).status, 403);
  const url = new URL((await finish()).headers.get("location"));
  assert.equal(url.searchParams.get("state"), "my-random-state");
  assert.equal((await finish()).status, 403);
  const token = (body) =>
    get("/token", { method: "POST", body: new URLSearchParams({ client_id, resource, ...body }) });
  const grant = {
    grant_type: "authorization_code",
    code: url.searchParams.get("code"),
    redirect_uri,
    code_verifier: verifier,
  };
  assert.equal((await token({ ...grant, code_verifier: "z".repeat(60) })).status, 400);
  const { access_token, refresh_token } = await (await token(grant)).json();
  assert.ok(access_token);
  assert.equal((await token(grant)).status, 400);
  const list = await (await rpc(access_token, "tools/list")).json();
  assert.ok(list.result.tools.some((x) => x.name === "my_permissions"));
  const spec = list.result.tools.find((t) => t.name === "open_request").inputSchema;
  assert.equal(spec.properties.attachments.items.properties.name.pattern, undefined);
  assert.ok(
    (
      await (
        await rpc(access_token, "tools/call", {
          name: "open_request",
          arguments: {
            key: "reject-bad-file",
            text: "x",
            attachments: [{ name: "bad/filename", mimeType: "image/png", base64: "eA==" }],
          },
        })
      ).json()
    ).result.isError,
  );
  const query = async () =>
    (await (await rpc(access_token, "tools/call", { name: "my_permissions", arguments: {} })).json()).result;
  assert.equal(JSON.parse((await query()).content[0].text).role, "超级管理员");
  const call = async (name, args) =>
    (await (await rpc(access_token, "tools/call", { name, arguments: args })).json()).result;
  const req = { key: "sample-case-001", text: "private test" };
  const start = async () => JSON.parse((await call("open_request", req)).content[0].text);
  const { deliveryId } = await start();
  assert.equal((await start()).deliveryId, deliveryId);
  assert.ok((await call("open_request", { ...req, text: "changed" })).isError);
  assert.match((await call("read_feedback", { deliveryId })).content[0].text, /private test/);
  const bad = await (
    await rpc(access_token, "tools/call", { name: "read_feedback", arguments: { deliveryId: hash("other") } })
  ).json();
  assert.ok(bad.error || bad.result.isError);
  policy.routes.private.disabled = ["self"];
  save();
  assert.ok((await query()).isError);
  const after = await (await rpc(access_token, "tools/list")).json();
  assert.ok(!after.result.tools.some((t) => t.name === "my_permissions"));
  const audit = readFileSync(file + ".audit", "utf8");
  assert.ok(audit.includes("my_permissions") && !audit.includes(access_token));
  const refresh = { grant_type: "refresh_token", refresh_token };
  const rotated = await (await token(refresh)).json();
  assert.ok(rotated.access_token);
  assert.equal((await token(refresh)).status, 400);
  await get("/revoke", { method: "POST", body: new URLSearchParams({ client_id, token: rotated.access_token }) });
  assert.equal((await rpc(rotated.access_token, "tools/list")).status, 401);
});

// Local AI workers must retain original message context on the shared service.
test(
  "worker socket serves the same MCP session without accepting arbitrary config paths",
  { skip: process.platform === "win32" },
  async (t) => {
    const { workers } = await import("../remote-socket.mjs");
    const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
    const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");
    const dir = mkdtempSync(join(tmpdir(), "pw66-"));
    // Keep the socket name within AF_UNIX limits even for long CI scratch paths.
    const cwd = process.cwd();
    process.chdir(dir);
    t.after(() => process.chdir(cwd));
    const socket = "./socket",
      config = join(dir, "cfg"),
      context = join(dir, "context");
    writeFileSync(
      config,
      JSON.stringify({
        stateDir: dir,
        contextRoot: dir,
        allowedConversations: [hash("me")],
        repo: "test/repo",
        mcpSocket: socket,
      }),
      { mode: 0o600 },
    );
    writeFileSync(context, JSON.stringify({ events: [], marker: "original" }));
    const local = workers(socket, [config], (await import("../mcp.mjs")).openTools);
    await once(local, "listening");
    t.after(() => {
      local.close();
      rmSync(dir, { recursive: true, force: true });
    });
    const client = new Client({ name: "codex", version: "1" });
    t.after(() => client.close());
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [new URL("../mcp.mjs", import.meta.url).pathname, "--config", config],
        env: { AGENT_AUTOLOOP_CONTEXT: context },
        stderr: "pipe",
      }),
    );
    const result = await client.callTool({ name: "read_context", arguments: {} });
    assert.match(result.content[0].text, /original/);
    const { connect } = await import("node:net");
    const bad = connect(socket);
    bad.write(JSON.stringify({ config: context, context }) + "\n");
    bad.resume();
    await once(bad, "close");
  },
);

test("ChatGPT discovery preserves every tool without nonportable patterns or schema references", async () => {
  const { catalog } = await import("../remote-catalog.mjs");
  const inputSchema = {
    type: "object",
    $schema: "http://json-schema.org/draft-07/schema#",
    properties: {
      name: { type: "string", pattern: "^[^\\p{Cc}|]+$" },
      filename: { type: "string", pattern: "^[^/\\\\\\x00-\\x1f]+$" },
      key: { type: "string", pattern: "^[a-f0-9]{64}$" },
      copy: { $ref: "#/properties/key" },
    },
  };
  const tools = Array.from({ length: 33 }, (_, n) => ({
    name: "test_" + n,
    inputSchema,
    annotations: { readOnlyHint: n % 2 === 0 },
  }));
  const out = catalog(tools);
  assert.deepEqual(
    out.map((x) => x.name),
    tools.map((x) => x.name),
  );
  assert.deepEqual(
    out.map((x) => x.annotations),
    tools.map((x) => x.annotations),
  );
  const p = out[0].inputSchema.properties;
  assert.equal(p.name.pattern, undefined);
  assert.equal(p.filename.pattern, undefined);
  assert.deepEqual(p.copy, inputSchema.properties.key);
  assert.ok(inputSchema.properties.name.pattern);
  assert.throws(() => catalog([{ inputSchema: { $ref: "https://invalid.example" } }]), /external_reference/);
});

test("cloud origin is fixed, authenticated and never follows redirects or falls back on a failed write", async (t) => {
  const env = { ORIGIN: "https://edge.example", MCP_ORIGIN: "https://origin.example", ORIGIN_SECRET: "c".repeat(64) };
  const request = () =>
    new Request(env.ORIGIN + "/mcp", {
      method: "POST",
      body: "{}",
      headers: { "content-length": "2", "x-origin-key": "fake", authorization: "Bearer test" },
    });
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push({ url, init });
    return new Response("{}", { status: 201, headers: { "x-origin-key": "leak" } });
  });
  const response = await edge.fetch(request(), env);
  assert.equal(response.status, 201);
  assert.equal(response.headers.has("x-origin-key"), false);
  assert.equal(calls.length, 1);
  assert.equal(String(calls[0].url), env.MCP_ORIGIN + "/mcp");
  assert.equal(calls[0].init.redirect, "manual");
  const headers = new Headers(calls[0].init.headers);
  assert.equal(headers.get("x-origin-key"), env.ORIGIN_SECRET);
  assert.equal(headers.get("authorization"), "Bearer test");
  assert.equal((await edge.fetch(request(), { ...env, MCP_ORIGIN: "http://example.com" })).status, 503);
  assert.equal((await edge.fetch(request(), { ...env, ORIGIN_SECRET: "" })).status, 503);
  assert.equal(calls.length, 1);
  const dir = mkdtempSync(join(tmpdir(), "origin-test-"));
  const { app, db } = gateway({
    origin: env.ORIGIN,
    originSecret: env.ORIGIN_SECRET,
    db: join(dir, "db"),
    subject: "a".repeat(64) + ":" + "b".repeat(64),
  });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  t.mock.restoreAll();
  const url = "http://127.0.0.1:" + server.address().port + "/health";
  assert.equal((await fetch(url)).status, 403);
  assert.equal((await fetch(url, { headers: { "x-origin-key": env.ORIGIN_SECRET } })).status, 200);
});

test("origin failure never sends a second copy through the old connector", async (t) => {
  const env = {
    ORIGIN: "https://edge.example",
    MCP_ORIGIN: "https://origin.example",
    ORIGIN_SECRET: "c".repeat(64),
    CONNECTOR: "test",
    BRIDGE: {
      get() {
        assert.fail("connector reused");
      },
    },
  };
  const mock = t.mock.method(globalThis, "fetch", async () => {
    throw Error("offline");
  });
  const req = new Request(env.ORIGIN + "/mcp", { method: "POST", body: "{}", headers: { "content-length": "2" } });
  assert.equal((await edge.fetch(req, env)).status, 503);
  assert.equal(mock.mock.callCount(), 1);
});
