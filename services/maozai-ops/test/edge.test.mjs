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
