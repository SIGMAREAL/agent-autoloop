// Installing a public Skill must not grant access, leak a device key or let devices authorize each other.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { setup, client, install } from "../cli.mjs";
import worker from "../worker.mjs";

const binder = "mb_" + "c".repeat(43);
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "maozai-skill-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let snapshot;
  const env = {
    KEYS: "{}",
    BINDER_HASH: createHash("sha256").update(binder).digest("hex"),
    ACCESS: {
      async put(k, v) {
        snapshot = JSON.parse(v);
      },
      async get() {
        return snapshot && { json: async () => snapshot };
      },
    },
    ASSETS: { list: async () => ({ objects: [{ key: "Logo/x.png", size: 2 }] }) },
  };
  const request = (url, init) => worker.fetch(new Request(url, init), env);
  const publish = async (devices, key = binder) =>
    request("https://assets.test/v1/devices", {
      method: "PUT",
      body: JSON.stringify({ devices }),
      headers: { authorization: "Bearer " + key },
    });
  return {
    dir,
    request,
    publish,
    expire: () => {
      snapshot.expires = Date.now() - 1;
    },
  };
}
test("only a private group service may activate a local device, and removal or expired membership blocks it", async (t) => {
  const { dir, request, publish, expire } = fixture(t);
  const first = await setup(dir, request);
  const file = join(dir, "device.key"),
    key = readFileSync(file, "utf8").trim();
  assert.equal(first.configured, false);
  assert.equal(first.confirmation, (await setup(dir, request)).confirmation);
  assert.ok(!JSON.stringify(first).includes(key));
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o077, 0);
  const id = first.confirmation.split(" ")[1];
  assert.equal((await publish([id], key)).status, 401);
  assert.equal((await publish([id])).status, 200);
  assert.equal((await setup(dir, request)).configured, true);
  assert.equal((await client(file, request).list())[0].path, "Logo/x.png");
  const fake = join(dir, "copied");
  writeFileSync(fake, "md_" + id.replace(".", "_"));
  await assert.rejects(client(fake, request).list(), /401/);
  await publish([]);
  await assert.rejects(client(file, request).list(), /401/);
  await publish([id]);
  expire();
  await assert.rejects(client(file, request).list(), /401/);
});
test("installer adds a discoverable skill, preserves user changes and never replaces existing credentials", async (t) => {
  const { dir, request } = fixture(t);
  const fetchFile = async (u) => new Response(String(u).endsWith("SKILL.md") ? "# example" : "interface: {}");
  const dest = await install(dir, fetchFile);
  const manifest = join(dest, "SKILL.md");
  assert.equal(readFileSync(manifest, "utf8"), "# example");
  assert.ok(statSync(join(dest, "scripts", "cli.mjs")).size > 0);
  assert.equal(await install(dir, fetchFile), dest);
  writeFileSync(manifest, "my changes");
  await assert.rejects(install(dir, fetchFile), /skill_conflict/);
  assert.equal(readFileSync(manifest, "utf8"), "my changes");
  writeFileSync(join(dir, "owner.key"), "ma_" + "h".repeat(43));
  await assert.rejects(setup(dir, request), /401/);
  assert.equal(readFileSync(join(dir, "owner.key"), "utf8"), "ma_" + "h".repeat(43));
});
