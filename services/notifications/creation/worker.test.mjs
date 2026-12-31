// Retrying an unconfirmed send can recover the original message without changing its contents.
import { createHash } from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import { publish } from "./worker.mjs";
import { creationView } from "./view.mjs";
const row = { id: "key", revision: "2", status: "failed", created_at: "2026-01-01T16:00:00Z", pet_name: "猫" };
test("ambiguous receipt is saved then patched before acknowledging the latest revision", async () => {
  const calls = [];
  await publish(
    { ...row, attempted: new Date() },
    async (m) => {
      calls.push(m.ref);
      return "saved";
    },
    async (ref) => calls.push("store " + ref),
  );
  assert.deepEqual(calls, [undefined, "store saved", "saved"]);
});
test("failed patch never falls back to a new message", async () => {
  const calls = [];
  await assert.rejects(
    publish({ ...row, ref: "saved" }, async (m) => {
      calls.push(m.ref);
      throw Error("retry");
    }),
  );
  assert.deepEqual(calls, ["saved"]);
});
test("A2UI shows Beijing time and no raw identifiers or invented telemetry", () => {
  const { view, tone } = creationView({ ...row, user_id: "private-data" });
  const text = JSON.stringify(view);
  assert.match(text, /2026-01-02 00:00:00/);
  assert.match(text, /未上报/);
  assert.doesNotMatch(text, /private-data/);
  assert.equal(tone, "error");
});
test("progress, account age, attribution, both admin links and post-creation drag stay distinct", () => {
  const data = {
    ...row,
    session_id: "onboarding:example",
    user_id: "12345678-1234-4123-a123-123456789abc",
    status: "completed",
    registered_at: "2026-01-01T16:00:00Z",
    prior: false,
    provider: "phone",
    distribution: "website",
    code: "SAMPLE",
    batch: "校园渠道",
    signup: true,
    image_total: 11,
    image_completed: 11,
    drag_count: 17,
    first_drag: "2026-01-01T16:01:00Z",
  };
  const text = JSON.stringify(creationView(data));
  for (const value of [
    "新用户",
    "首次创建",
    "官网",
    "手机号",
    "校园渠道",
    "注册用码",
    "SAMPLE",
    "11/11",
    "17 次",
    "00:01",
    "/admin/users/",
    "/admin/pet-creations/onboarding%3Aexample",
  ])
    assert.ok(text.includes(value), value);
  const old = JSON.stringify(
    creationView({
      ...data,
      registered_at: "2026-01-01T15:59:59Z",
      prior: true,
      signup: false,
      context: "first_pet_bootstrap",
    }),
  );
  assert.match(old, /老用户/);
  assert.match(old, /再次创建/);
  assert.match(old, /创建时补填/);
});
test("failure shows a safe stage and reason, never raw diagnostics or untrusted photo hosts", () => {
  const text = JSON.stringify(
    creationView({
      ...row,
      step: "runtime",
      error_code: "completion_runtime_timeout",
      error_message: "private-token",
      reference_key: "https://internal.example/secret",
      session_id: "../admin?q=secret",
    }),
  );
  assert.match(text, /超时/);
  assert.doesNotMatch(text, /private-token|secret/);
});
test("the uploaded reference is bound to the session, including during creation", () => {
  const session_id = "onboarding:example";
  const path =
    "creation-orchestrator/" +
    createHash("sha256").update(session_id).digest("hex") +
    "/0000-" +
    "a".repeat(64) +
    "-" +
    "b".repeat(64) +
    ".jpg";
  const view = creationView({ ...row, session_id, status: "running", reference_key: path }).view;
  assert.match(JSON.stringify(view), /urn:petwins:creation-reference/);
  assert.doesNotMatch(JSON.stringify(view), /creation-orchestrator/);
  assert.doesNotMatch(
    JSON.stringify(creationView({ ...row, session_id: "different", reference_key: path }).view),
    /urn:petwins/,
  );
});
test("private account row shows only the applicable login and keeps a full Apple relay address", () => {
  const email = "a-long-address-for-private-relay-testing-1234567890@privaterelay.appleid.com";
  const account = (provider, identifier) =>
    JSON.stringify(creationView({ ...row, provider, login_identifier: identifier }).view);
  assert.match(account("phone", "+8613800000000"), /🐾.*13800000000/);
  for (const provider of ["email", "apple", "web_apple"]) {
    assert.ok(account(provider, email).includes(email));
    assert.match(account(provider, null), /邮箱未提供/);
  }
  for (const provider of ["wechat", "web_wechat"]) {
    assert.match(account(provider, email), /微信/);
    assert.doesNotMatch(account(provider, email), /privaterelay|手机号/);
  }
  assert.doesNotMatch(account("phone", email), /privaterelay/);
  assert.doesNotMatch(account("apple", "+8613800000000"), /13800000000/);
});
test("only the official account avatar can be loaded, without exposing its URL in A2UI", () => {
  const url = "https://thirdwx.qlogo.cn/mmopen/vi_32/opaque_account_id/132";
  const card = creationView({ ...row, provider: "wechat", avatar_url: url });
  assert.match(JSON.stringify(card.view), /urn:petwins:account-avatar/);
  assert.doesNotMatch(JSON.stringify(card.view), /qlogo|opaque_account_id/);
  assert.equal(typeof card.avatar, "function");
  for (const invalid of [
    url + "?redirect=other",
    url.replace("qlogo.cn", "qlogo.cn.example"),
    url.replace("https:", "http:"),
    url.replace("vi_32", ".."),
  ])
    assert.equal(creationView({ ...row, avatar_url: invalid }).avatar, undefined);
});
test("revocation is safe to retry but a lost response stays ambiguous", async () => {
  const { guardedPost } = await import("./worker.mjs");
  let posted = 0;
  const post = async () => {
    posted++;
    throw Error("lost response");
  };
  const denied = guardedPost(() => {
    throw Error("revoked");
  }, post);
  await assert.rejects(denied({}), { beforeSend: true });
  assert.equal(posted, 0);
  const send = guardedPost(() => {}, post);
  await assert.rejects(send({}), (err) => err.message === "lost response" && !err.beforeSend);
  assert.equal(posted, 1);
});
