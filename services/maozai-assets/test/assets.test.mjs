// Prevent a missing key, a path alias or a second writer from exposing or replacing private objects.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import worker from "../worker.mjs";
const digest = (s) => createHash("sha256").update(s).digest("hex");
const key = "ma_" + "x".repeat(43);
function send(path, init = {}, bucket = null, token = key) {
  return worker.fetch(
    new Request("https://assets.test/v1/" + path, {
      ...init,
      headers: { Authorization: "Bearer " + token, ...init.headers },
    }),
    { KEYS: JSON.stringify({ [digest(key)]: "owner" }), ASSETS: bucket },
  );
}
test("requires a recognized key even for list and metadata", async () => {
  for (const path of ["assets", "asset?path=x"]) assert.equal((await send(path, {}, null, key + "a")).status, 401);
});
test("rejects alias paths and deletion", async () => {
  for (const path of ["a/../b", "/a", "a//b", "a\\b", "./x", "a\n.png"])
    assert.equal((await send("asset?path=" + encodeURIComponent(path))).status, 400);
  assert.equal((await send("asset?path=x", { method: "DELETE" })).status, 405);
});
test("conditional put verifies digest and second writer cannot overwrite", async () => {
  const bucket = {
    put: async (k, v, opt) => {
      assert.equal(k, "产品/猫.png");
      assert.equal(opt.onlyIf.get("if-none-match"), "*");
      assert.equal(opt.sha256, digest("data"));
      assert.equal(opt.customMetadata.author, "owner");
      return null;
    },
  };
  const req = { method: "PUT", headers: { "x-content-sha256": digest("data"), "content-length": "4" }, body: "data" };
  assert.equal((await send("asset?path=产品/猫.png", req, bucket)).status, 409);
});
test("only exposes authenticated metadata and streams original bytes", async () => {
  const obj = { key: "猫.txt", size: 3, body: "foo", customMetadata: { sha256: digest("foo"), author: "owner" } };
  const bucket = { list: async () => ({ objects: [obj], truncated: false }), get: async () => obj };
  const { items } = await (await send("assets", {}, bucket)).json();
  assert.deepEqual(items, [{ path: "猫.txt", size: 3, sha256: digest("foo") }]);
  const r = await send("asset?path=猫.txt", {}, bucket);
  assert.equal(r.headers.get("cache-control"), "private, no-store");
  assert.equal(await r.text(), "foo");
});
