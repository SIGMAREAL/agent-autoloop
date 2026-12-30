// Do not turn a name collision into an account match or let untrusted reports select arbitrary source files.
import { test } from "node:test";
import assert from "node:assert/strict";
import { creationEvidence, inspectSource } from "../bug-investigation.mjs";
const record = {
  subject: "account-123",
  sid: "session-123",
  ver: "0.1.123",
  os: "27.0",
  platform: "macos",
  channel: "website",
  failure: "completion_runtime_timeout",
  phase: "await_ack",
  duration: 180010,
  recovered: 4200,
  local: true,
  received: false,
  acknowledged: false,
  later_ack: true,
  at: "2026-12-20 19:10",
};
test("only unique corroborated creation history is a candidate and identities never leave the reader", async () => {
  const query = async () => ({ rows: [record], complete: true });
  const input = { petName: "团子", at: Date.now() };
  const r = await creationEvidence(input, {}, query);
  assert.equal(r.state, "candidate");
  assert.ok(!JSON.stringify(r).includes("account-123") && !JSON.stringify(r).includes("session-123"));
  assert.match(r.environment, /0\.1\.123/);
  assert.match(r.timeline, /await_ack/);
  assert.match(r.timeline, /未见桌面接收记录.*未见桌面应答记录.*后续已应答/);
  const partial = await creationEvidence(input, {}, async () => ({
    rows: [{ ...record, received: true, acknowledged: null, later_ack: null }],
  }));
  assert.match(partial.timeline, /桌面已接收/);
  assert.doesNotMatch(partial.timeline, /未见桌面应答记录|后续已应答/);
  assert.equal((await creationEvidence(input, {}, async () => ({ rows: [record, record] }))).state, "ambiguous");
  assert.equal(
    (await creationEvidence(input, {}, async () => ({ rows: [{ ...record, failure: null }] }))).state,
    "unknown",
  );
  assert.equal((await creationEvidence({ ...input, petName: "abc' OR true" }, {}, query)).state, "unknown");
});
test("code lookup cannot access unrelated files, arbitrary refs or shell arguments", () => {
  for (const file of ["../.git/config", "src/../../secret.ts", "src/app.env", "/etc/passwd", "src/foo:bar.ts"])
    assert.throws(() => inspectSource({ source: "/missing", base: "master" }, { file, line: 1 }), /invalid_source/);
});

test("a consumed sign-in and an account binding are separate facts", async () => {
  const lookup = (fields) =>
    creationEvidence({ petName: "团子", at: Date.now() }, {}, async () => ({ rows: [{ ...record, ...fields }] }));
  const d = await lookup({ login: "wechat", login_at: "2026-12-16 00:22", bound: "wechat" });
  assert.equal(d.login, "微信");
  assert.equal(d.loginAt, "2026-12-16 00:22");
  assert.equal(d.bound, "微信");
  const only = await lookup({ bound: "wechat,phone", login: "unknown_private_value" });
  assert.equal(only.login, undefined);
  assert.equal(only.bound, "微信、手机号");
});

test("a failed desktop handoff blocks the new pet even if the desktop later recovers", async () => {
  const read = async (fields) =>
    (
      await creationEvidence({ petName: "团子", at: Date.now() }, {}, async () => ({
        rows: [{ ...record, ...fields }],
      }))
    ).impact;
  assert.match(await read({}), /接回.*当时无法.*新宠物.*后续.*就绪/);
  assert.doesNotMatch(await read({ recovered: null }), /就绪|整个应用/);
  assert.equal(await read({ phase: "capture" }), undefined);
  assert.equal(await read({ failure: "other_failure" }), undefined);
});
