// A bearer link must never turn into a permanent, writable or expandable bucket grant.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import worker from "../worker.mjs";
const key = "ma_" + "s".repeat(43);
function setup() {
  const objects = ["猫/<img>.mp4", "other/x.jpg"].map((key) => ({
    key,
    size: 3,
    body: "cat",
    customMetadata: { sha256: "f".repeat(64) },
  }));
  const store = new Map();
  const env = {
    KEYS: JSON.stringify({ [createHash("sha256").update(key).digest("hex")]: "bot" }),
    ACCESS: {
      put: async (k, v) => store.set(k, JSON.parse(v)),
      get: async (k) => (store.has(k) ? { json: async () => store.get(k) } : null),
    },
    ASSETS: {
      list: async () => ({ objects, truncated: false }),
      get: async (p) => objects.find((x) => x.key === p),
      head: async (p) => objects.find((x) => x.key === p),
    },
  };
  const request = (path, options) => worker.fetch(new Request(new URL(path, "https://assets.test"), options), env);
  const grant = (paths) =>
    request("/v1/shares", {
      method: "POST",
      headers: { Authorization: "Bearer " + key },
      body: JSON.stringify({ paths }),
    });
  return { objects, store, request, grant, env };
}
test("exact snapshot with escaped filenames, expiry, no write or index substitution", async () => {
  const { objects, store, request, grant } = setup();
  const reply = await grant([objects[0].key]);
  assert.equal(reply.status, 201);
  const { url, expires } = await reply.json();
  assert.ok(expires > Date.now() && expires <= Date.now() + 86400000);
  const page = await (await request(url)).text();
  assert.match(page, /&lt;img&gt;/);
  assert.doesNotMatch(page, /other|<img>|ma_ss/);
  assert.equal(await (await request(url + "/0")).text(), "cat");
  assert.equal((await request(url + "/1")).status, 404);
  assert.equal((await request(url + "/0", { method: "PUT" })).status, 405);
  assert.equal((await request(url + "x")).ok, false);
  objects[0].customMetadata.sha256 = "e".repeat(64);
  assert.equal((await request(url + "/0")).ok, false);
  for (const v of store.values()) v.expires = 0;
  assert.equal((await request(url)).status, 410);
});
test("only bot can issue shares and every selection must exist", async () => {
  const { objects, grant, env } = setup();
  assert.equal((await grant(["missing"])).ok, false);
  env.KEYS = env.KEYS.replace("bot", "other");
  assert.equal((await grant([objects[0].key])).ok, false);
});
