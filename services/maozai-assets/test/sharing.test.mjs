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
  const expired = await (await request(url)).text();
  assert.match(expired, /gallery.js/);
  assert.doesNotMatch(expired, /data-size|&lt;img&gt;/);
});
test("only bot can issue shares and every selection must exist", async () => {
  const { objects, grant, env } = setup();
  assert.equal((await grant(["missing"])).ok, false);
  env.KEYS = env.KEYS.replace("bot", "other");
  assert.equal((await grant([objects[0].key])).ok, false);
});

test("gallery keeps downloads separate and scopes preview ranges to the same immutable item", async () => {
  const { objects, grant, request, env, store } = setup();
  const { url } = await (await grant(objects.map((o) => o.key))).json();
  const html = await (await request(url)).text();
  assert.match(html, /src="\/gallery.js"/);
  assert.match(html, /data-size="3"/);
  assert.equal((await request(url + "/0")).headers.get("content-type"), "application/octet-stream");
  const video = url + "/0?preview=1";
  assert.equal((await request(video, { method: "HEAD" })).headers.get("content-type"), "video/mp4");
  assert.equal((await request(url + "/1?preview=1")).headers.get("content-type"), "image/jpeg");
  const get = env.ASSETS.get;
  env.ASSETS.get = async (path, { range }) => {
    const obj = await get(path);
    return { ...obj, body: obj.body.slice(range.offset, range.offset + range.length) };
  };
  for (const [range, wanted, start] of [
    ["bytes=0-1", "ca", 0],
    ["bytes=-1", "t", 2],
    ["bytes=1-", "at", 1],
    ["bytes=1-99", "at", 1],
  ]) {
    const r = await request(video, { headers: { range } });
    assert.equal(r.status, 206);
    assert.equal(r.headers.get("content-range"), "bytes " + start + "-" + (start + wanted.length - 1) + "/3");
    assert.equal(await r.text(), wanted);
  }
  const outside = await request(video, { headers: { range: "bytes=3-" } });
  assert.equal(outside.status, 416);
  assert.equal(outside.headers.get("content-range"), "bytes */3");
  assert.equal((await request(url + "/2?preview=1")).status, 404);
  for (const v of store.values()) v.expires = 0;
  assert.equal((await request(video)).status, 410);
});
test("uploaded HTML, SVG and scripts cannot run on the share origin", async () => {
  const { objects, grant, request } = setup();
  for (const ext of ["html", "svg", "js", "mjs"]) {
    objects[0].key = "file." + ext;
    const { url } = await (await grant([objects[0].key])).json();
    assert.equal((await request(url + "/0?preview=1")).ok, false);
    assert.match((await request(url + "/0")).headers.get("content-disposition"), /^attachment/);
  }
});

test("the private thumbnail matches the granted hash, never substitutes for the original and expires with it", async () => {
  const { objects, grant, request, store, env } = setup();
  const f = objects[1];
  f.size = 90000;
  const { url } = await (await grant([f.key])).json();
  const read = env.ACCESS.get;
  const thumb = url + "/0?preview=thumb";
  const cached = "previews/v1/" + f.customMetadata.sha256 + ".webp";
  env.ACCESS.get = async (k) => (k === cached ? { size: 4, body: "tiny" } : read(k));
  const preview = await request(thumb);
  assert.equal(preview.headers.get("content-type"), "image/webp");
  assert.equal(await preview.text(), "tiny");
  assert.equal(await (await request(url + "/0?preview=1")).text(), "cat");
  assert.equal(await (await request(url + "/0")).text(), "cat");
  assert.equal((await request(url + "/1?preview=thumb")).status, 404);
  env.ACCESS.get = read;
  assert.equal(await (await request(thumb)).text(), "cat");
  env.ACCESS.get = async (k) => (k === cached ? { size: 4, body: "tiny" } : read(k));
  f.customMetadata.sha256 = "a".repeat(64);
  assert.equal((await request(thumb)).status, 404);
  for (const v of store.values()) v.expires = 0;
  assert.equal((await request(thumb)).status, 410);
});
