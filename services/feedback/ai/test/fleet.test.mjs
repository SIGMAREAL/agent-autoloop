// A sleeping leader, stale standby or failed upgrade must not cause two consumers or downgrade a release.
import test from "node:test";
import assert from "node:assert/strict";
import { step, ttl, handler } from "../fleet/witness.mjs";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import WebSocket from "ws";
import { startPool } from "../pool-server.mjs";
import { delta, apply } from "../../../../scripts/fleet/facts.mjs";
import { DatabaseSync } from "node:sqlite";
import { openView, commit } from "../../../../kernel/store.ts";
const a = "a".repeat(40),
  b = "b".repeat(40);
const req = (node, extra = {}) => ({
  node,
  session: node.repeat(10).slice(0, 32),
  running: a,
  ready: a,
  epoch: 0,
  ...extra,
});
test("only a synchronized peer can replace an expired owner; late renewals lose", () => {
  let s = step(null, req("book"), 0);
  assert.equal(s.owner, "book");
  s = step(s, req("mini", { epoch: 1 }), ttl - 1);
  assert.equal(s.owner, "book");
  assert.equal(step(s, req("mini"), ttl + 1).owner, null);
  s = step(s, req("mini", { epoch: 1 }), ttl + 1);
  assert.equal(s.owner, "mini");
  assert.equal(s.epoch, 2);
  assert.equal(step(s, req("book", { epoch: 1 }), ttl + 2).owner, "mini");
});
test("both releases must be staged, owner drains, failed upgrade restores last good revision", () => {
  let s = step(null, req("book"), 0);
  s = step(s, req("book", { epoch: 1, ready: b, drained: true }), 5);
  assert.equal(s.release, a);
  s = step(s, req("mini", { epoch: 1, ready: b }), 10);
  s = step(s, req("book", { epoch: 1, ready: b }), 15);
  assert.equal(s.release, a);
  s = step(s, req("book", { epoch: 1, ready: b, drained: true }), 20);
  assert.equal(s.release, b);
  assert.equal(s.owner, null);
  assert.equal(step(s, req("mini", { epoch: 1 }), 21).owner, null);
  s = step(s, req("mini", { epoch: 1, running: b, ready: b }), 22);
  assert.equal(s.owner, "mini");
  s = step(s, req("mini", { epoch: 2, running: b, ready: b, failed: true }), 23);
  assert.equal(s.release, a);
  assert.equal(s.rejected, b);
});
test("no access to the witness with a missing or invalid credential", async () => {
  for (const token of ["", "Bearer other"])
    assert.equal(
      (await handler(new Request("https://example/lease", { method: "POST", headers: { authorization: token } }), {}))
        .status,
      403,
    );
});
test("old executor cannot join new pool with a valid token", async (t) => {
  const d = mkdtempSync(join("/tmp", "revision-")),
    token = randomBytes(32).toString("hex");
  const pool = await startPool({ port: 0, socket: join(d, "s"), nodes: [{ id: "mini", token }], revision: a });
  t.after(async () => {
    await pool.close();
    rmSync(d, { recursive: true, force: true });
  });
  const connect = (revision) =>
    new WebSocket("ws://127.0.0.1:" + pool.port + "/v1/executors", {
      headers: { authorization: "Bearer " + token, "x-node-id": "mini", "x-release": revision },
    });
  assert.match((await once(connect(b), "error"))[0].message, /403/);
  const good = connect(a);
  await once(good, "open");
  good.close();
});
test("replication restores projection and rejects divergent log or missing rows", () => {
  const src = new DatabaseSync(":memory:"),
    dst = new DatabaseSync(":memory:");
  const view = openView(src, "v");
  openView(dst, "v");
  const row = (n) => ({ seq: n, changes: [{ table: "config", key: "s", row: { id: n } }] });
  commit(src, view, () => [row(1), row(2)]);
  const chunk = delta(src, 0);
  assert.throws(() => apply(dst, { ...chunk, rows: chunk.rows.slice(1) }));
  apply(dst, chunk);
  assert.equal(openView(dst, "v").seq, 2);
  assert.throws(() => apply(dst, { ...delta(src, 2), anchor: "bad" }));
  src.close();
  dst.close();
});
import { permitted } from "../../../../scripts/fleet/replica.mjs";
test("replica excludes personal files, paths outside its inbox and live SQLite journals", () => {
  assert.ok(permitted(".config/maozai-mcp/auth.sqlite"));
  assert.ok(permitted(".local/state/petwins-feedback-ai/enterprise-bugs/governance/queue.sqlite"));
  assert.ok(!permitted(".local/state/petwins-feedback-ai/enterprise-bugs/governance/other.sqlite"));
  assert.ok(!permitted(".local/state/petwins-feedback-ai/enterprise/../../secret"));
  assert.ok(!permitted(".local/state/petwins-feedback-ai/enterprise/feedback.sqlite-wal"));
  assert.ok(!permitted(".ssh/id_ed25519"));
});

test("a previously healthy but stale replica cannot campaign until refreshed", () => {
  const s = step(null, req("book"), 0);
  assert.equal(step(s, req("mini", { epoch: 1, observe: true }), ttl + 1).owner, null);
});
test("a process from a superseded lease cannot release another session", () => {
  const s = step(null, req("book"), 0);
  const late = step(s, req("book", { epoch: 1, session: "f".repeat(32), failed: true }), 25);
  assert.equal(late.owner, "book");
  assert.equal(late.expires, s.expires);
});

test("the MCP gateway can load the public connector after feedback installation", async () => {
  const { connector } = await import("../../../maozai-ops/connector.mjs");
  assert.equal(typeof connector, "function");
});

import { createServer } from "node:http";
import { spawn } from "node:child_process";
test("the MCP connector tunnels a WebSocket through the host's explicit HTTPS proxy", async (t) => {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const probe = spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import {connector} from "${new URL("../../../maozai-ops/connector.mjs", import.meta.url)}";connector("https://relay.invalid",{key:"a".repeat(64)},()=>{});setTimeout(()=>process.exit(2),3500)`,
    ],
    { env: { NODE_USE_ENV_PROXY: "1", HTTPS_PROXY: "http://127.0.0.1:" + server.address().port }, stdio: "ignore" },
  );
  t.after(() => {
    probe.kill();
    server.close();
  });
  const received = once(server, "connect").then(([req, socket]) => {
    socket.destroy();
    return req.url;
  });
  assert.equal(await Promise.race([received, once(probe, "exit").then(() => "no CONNECT")]), "relay.invalid:443");
});
