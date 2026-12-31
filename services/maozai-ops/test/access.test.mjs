// A forwarded URL must never grant the original viewer's data access.
import test from "node:test";
import assert from "node:assert/strict";
import { authorize, deviceLogin } from "../access.mjs";
import { createHash } from "node:crypto";
test("every open checks tenant, group membership or the exact private chat", async () => {
  const user = { open_id: "ou_one", tenant_key: "corp" };
  let member = true;
  const creds = { tenant: "corp", chats: ["oc_ops"], detail: "oc_ops" };
  const visible = () => authorize(user, { scope: "oc_ops", detail: true }, creds, async () => member);
  await visible();
  member = false;
  await assert.rejects(visible);
  await assert.rejects(authorize(user, { scope: "oc_other", detail: true }, creds, async () => true));
  await assert.rejects(authorize({ ...user, tenant_key: "other" }, { scope: "oc_ops" }, creds, async () => true));
  const scope = "dm:" + createHash("sha256").update(user.open_id).digest("hex");
  await authorize(user, { scope, detail: false }, creds);
  await assert.rejects(authorize({ ...user, open_id: "ou_two" }, { scope }, creds));
});
test("device handshake is one-use and never sends Feishu tokens or device codes to the page", async () => {
  let t = 0,
    polls = 0;
  const d = deviceLogin(
    { appId: "cli_1", appSecret: "hidden", tenant: "corp" },
    async (url, options) => {
      if (url.endsWith("device_authorization"))
        return {
          device_code: "secret-device",
          user_code: "TEST",
          verification_uri_complete: "https://accounts.feishu.cn/oauth/v1/device/verify?test=1",
          interval: 5,
          expires_in: 600,
        };
      if (url.endsWith("/token")) {
        polls++;
        return { access_token: "private" };
      }
      assert.equal(options.headers.Authorization, "Bearer private");
      return { code: 0, data: { tenant_key: "corp", open_id: "ou_one" } };
    },
    () => t,
  );
  const start = await d.start();
  assert(!JSON.stringify(start).includes("secret-device"));
  await assert.rejects(d.poll("random"));
  assert.equal(await d.poll(start.handle), null);
  assert.equal(polls, 0);
  t = 6000;
  const user = await d.poll(start.handle);
  assert.equal(user.open_id, "ou_one");
  assert(!JSON.stringify(user).includes("private"));
  await assert.rejects(d.poll(start.handle));
});

test("turning off analytics closes existing data links but keeps shared documents", async (t) => {
  const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { hash, realm } = await import("../../../platforms/core/rbac.mjs");
  const dir = mkdtempSync(tmpdir() + "/stats-revoke-");
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const file = dir + "/access",
    platform = "feishu",
    org = realm(platform, "corp", "app"),
    scope = "oc_ops";
  const c = { tenant: "corp", appId: "app", chats: [scope], ai: { platform, access: { file } } };
  const ops = {
    platform,
    realm: org,
    conversation: hash(scope),
    allow: ["statistics", "pages"],
    shared: ["statistics", "pages"],
  };
  const save = () =>
    writeFileSync(file, JSON.stringify({ owner: [org + ":" + hash("owner")], roles: {}, routes: { ops } }), {
      mode: 0o600,
    });
  const open = (source) =>
    authorize({ open_id: "ou_user", tenant_key: "corp" }, { scope, source }, c, async () => true);
  save();
  await open("onboarding");
  ops.disabled = ["statistics"];
  save();
  await assert.rejects(open("onboarding"));
  await assert.rejects(open("operations"));
  await open("document");
});
