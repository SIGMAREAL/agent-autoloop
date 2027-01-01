// A failing relay must not leave a 30-day session cookie on a shared computer after logout.
import test from "node:test";
import assert from "node:assert/strict";
import edge from "../edge.mjs";
test("offline logout expires local cookies without claiming server revocation", async () => {
  const origin = "https://maozai-ops.zhuyuxiang2xpi.workers.dev";
  const body = JSON.stringify({ op: "logout", id: "a".repeat(64) });
  const req = new Request(origin + "/api", {
    method: "POST",
    headers: { Origin: origin, "content-type": "application/json", "content-length": String(body.length) },
    body,
  });
  const res = await edge.fetch(req, {
    BRIDGE: { idFromName() {}, get: () => ({ fetch: async () => new Response(null, { status: 503 }) }) },
  });
  assert.equal(res.status, 503);
  assert.match(res.headers.get("set-cookie"), /__Host-session=;.*Max-Age=0/);
});

test("only same-origin script chunks are served with the private page protections", async () => {
  const origin = "https://maozai-ops.zhuyuxiang2xpi.workers.dev";
  const path = "/chunks/report-ABCDEFG1.js";
  const env = { ASSETS: { fetch: async (url) => new Response(url.pathname) }, BRIDGE: { idFromName() {}, get() {} } };
  const response = await edge.fetch(new Request(origin + path), env);
  assert.equal(await response.text(), path);
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  assert.match(response.headers.get("cache-control"), /no-store/);
  for (const url of [
    origin + path + "?extra",
    origin + path + ".map",
    origin + "/SKILL.md",
    "https://other.example" + path,
  ])
    assert.equal((await edge.fetch(new Request(url), env)).status, 404);
});

test("only the active OAuth bridge can exchange a page ticket and authorize its own browser", async () => {
  const origin = "https://maozai-ops.zhuyuxiang2xpi.workers.dev";
  const id = "b".repeat(64),
    key = "d".repeat(64);
  const env = {
    OPERATION_CONNECTOR: key,
    BRIDGE: {
      idFromName: (k) => k,
      get: (k) => ({
        fetch: async (_, r) => {
          assert.equal(k, "operation");
          const body = JSON.parse(r.body);
          assert.equal(body.session, undefined);
          return Response.json({ status: 200, data: { ok: true }, operationSession: key });
        },
      }),
    },
  };
  const body = JSON.stringify({ op: "exchange", id, edits: { launch: "a".repeat(64) } });
  const req = new Request(origin + "/api", {
    method: "POST",
    headers: {
      Origin: origin,
      "content-type": "application/json",
      "content-length": String(body.length),
      cookie: "__Host-session=not-forwarded",
    },
    body,
  });
  const res = await edge.fetch(req, env);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("set-cookie"), /operation-.*Secure; HttpOnly; SameSite=Strict/);
  assert.deepEqual(await res.json(), { ok: true });
});

test("a plain link resolves at the lease holder, pairs privately, and never falls back on a failed write", async () => {
  const origin = "https://maozai-ops.zhuyuxiang2xpi.workers.dev",
    id = "c".repeat(64),
    pending = "d".repeat(64),
    device = "e".repeat(64);
  let writes = 0;
  const env = {
    OPERATION_CONNECTOR: "active",
    BRIDGE: {
      idFromName: (name) => name,
      get: (name) => ({
        fetch: async (_, opts) => {
          const req = JSON.parse(opts.body);
          assert.equal(name, "operation");
          assert.equal(req.session, undefined);
          if (req.op === "locate") {
            assert.deepEqual(req, { op: "locate", id });
            return Response.json({ status: 200 });
          }
          if (req.op === "pair") return Response.json({ status: 200, pair: pending, data: { code: "ABCDE-23456" } });
          if (req.op === "pair_poll") {
            assert.equal(req.pair, pending);
            return Response.json({ status: 200, device, data: { paired: true } });
          }
          if (req.op === "answer") {
            writes++;
            return new Response(null, { status: 503 });
          }
          return Response.json({ status: req.device === device ? 200 : 428 });
        },
      }),
    },
  };
  const send = (op, cookie = "") => {
    const body = JSON.stringify({ op, id, device, pair: pending });
    return edge.fetch(
      new Request(origin + "/api", {
        method: "POST",
        headers: {
          Origin: origin,
          "content-type": "application/json",
          "content-length": String(body.length),
          cookie: "__Host-session=private; " + cookie,
        },
        body,
      }),
      env,
    );
  };
  assert.equal((await send("view")).status, 428);
  const begin = await send("pair");
  assert.equal((await begin.json()).code, "ABCDE-23456");
  const pairCookie = begin.headers.get("set-cookie").split(";")[0];
  const result = await send("pair_poll", pairCookie);
  assert.deepEqual(await result.json(), { paired: true });
  assert.match(
    result.headers.get("set-cookie"),
    /__Host-dot=[a-f0-9]{64}; Path=\/; Secure; HttpOnly; SameSite=Strict; Max-Age=2592000/,
  );
  const cookie = "__Host-dot=" + device;
  assert.equal((await send("view", cookie)).status, 200);
  assert.equal((await send("answer", cookie)).status, 503);
  assert.equal(writes, 1);
  assert.match((await send("logout", cookie)).headers.get("set-cookie"), /__Host-dot=;.*Max-Age=0/);
});
