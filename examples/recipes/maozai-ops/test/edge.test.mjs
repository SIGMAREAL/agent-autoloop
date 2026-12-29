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
