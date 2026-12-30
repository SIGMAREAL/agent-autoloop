// A restart, a forwarded screenshot or a coincident failure must never identify a reporter or prove causality.
import { test } from "node:test";
import assert from "node:assert/strict";
import { diagnostics } from "../bug-diagnostic.mjs";
import { validateReadQuery } from "../production-data.mjs";
const at = Date.now();
const sid = "app-session-1234-1234567890-aaaaaaaaaaaaaaaaaaaaaaaa";
const input = {
  at,
  scope: "operation",
  text: "反馈编号 12345678-aaaa-1234-bbbb-123456789abc",
  action: "inventory.open",
};
const fault = { operation: "economy:openInventoryItem.afterCommit", kind: "locked", atMs: at - 4000 };
const row = { sid, anchor: at, faults: [fault], device: "secret", owner: "raw", version: "1.2.3", platform: "macos" };
const read = (rows, extra = {}, ph = async () => []) =>
  diagnostics(
    { ...input, ...extra },
    async (sql) => {
      validateReadQuery(sql);
      return { rows, complete: true };
    },
    ph,
  );
test("deduplicates recovered evidence, joins only the same action window, never leaks identifiers", async () => {
  const result = await read([row, row], {}, async () => [
    [sid, at - 3000, "inventory.open", "1:Start>2:Failed", "business_rejected"],
  ]);
  assert.equal(result.level, "direct");
  assert.equal(result.count, 1);
  assert.match(result.detail, /提交后/);
  assert.match(result.detail, /操作失败/);
  assert.doesNotMatch(JSON.stringify(result), /secret|session-|raw|12345678|inventory/);
});
test("ambiguous, partial, stale or incompatible evidence cannot confirm a failure", async () => {
  for (const rows of [
    [row, { ...row, sid: sid + "a" }],
    [row, { ...row, owner: "other" }],
    [{ ...row, faults: [{ ...fault, atMs: at - 600000 }] }],
    [{ ...row, faults: [{ ...fault, operation: "image:downloadAndSave" }] }],
  ]) {
    assert.notEqual((await read(rows))?.level, "direct");
  }
  assert.notEqual((await read([row], { text: "截图", platform: "macos", appVersion: "1.2.3" }))?.level, "direct");
  assert.notEqual((await diagnostics(input, async () => ({ complete: false, rows: [row] })))?.level, "direct");
  assert.notEqual((await read([row], { appVersion: "1.0.0" }))?.level, "direct");
});
test("only same-session same-action terminal failures qualify, not another PostHog session or a stale failure", async () => {
  const r = await read([row], {}, async () => [
    [sid + "x", at, "inventory.open", "1:Failed"],
    [sid, at, "share", "1:Failed"],
    [sid, at - 300000, "inventory.open", "1:Failed"],
  ]);
  assert.doesNotMatch(r.detail, /操作失败/);
});
test("a device-matched overdue job can isolate a stage, never the worker cause", async () => {
  const overdue = { ...row, faults: [], late: 1 };
  const result = await read([overdue], { scope: "travel" });
  assert.equal(result.level, "boundary");
  assert.match(result.detail, /归档/);
  assert.notEqual((await read([{ ...overdue, late: 2 }], { scope: "travel" }))?.state, "linked");
});
test("an old session, competing causes or missing action evidence prevent a direct verdict", async () => {
  for (const sample of [
    row,
    { ...row, emitter: sid + "next" },
    { ...row, faults: [fault, { ...fault, kind: "disk_full" }] },
  ]) {
    const result = await read([sample], {}, async () =>
      sample === row ? [] : [[sid, at - 3000, "inventory.open", "2:Failed"]],
    );
    assert.equal(result.level, "boundary");
  }
});

test("the existing signal reader accepts structured evidence and withholds raw data", async () => {
  const { signals } = await import("../bug-signals.mjs");
  const result = await signals(input, { reader: {} }, async (_reader, { sql }) => {
    assert.match(validateReadQuery(sql), /petwins_feedback/);
    return { rows: [row], complete: true };
  });
  assert.equal(result.state, "linked");
  assert.equal(result.sources[0].level, "boundary");
  assert.doesNotMatch(JSON.stringify(result), /session-|secret|raw|12345678/);
});
test("stable hidden overflow requires matching complaint, exact feedback, recent and unrecovered evidence", async () => {
  const options = { scope: "onboarding", action: null, text: input.text + " 下拉菜单被裁切" };
  const clip = { operation: "visual:menuAncestor", atMs: at - 5000 };
  const sample = { ...row, faults: [clip] };
  assert.equal((await read([sample], options)).level, "direct");
  for (const extra of [{ text: "下拉菜单被裁切" }, { text: input.text + " 下拉菜单没有被裁切" }, { text: input.text }])
    assert.notEqual((await read([sample], { ...options, ...extra }))?.level, "direct");
  for (const extra of [{ emitter: sid + "new" }, { faults: [{ ...clip, atMs: at - 61000 }] }])
    assert.notEqual((await read([{ ...sample, ...extra }], options))?.level, "direct");
});
test("a slow system call can return, it never proves a blocked permission or approval", async () => {
  const slow = { operation: "system:inputAccess", elapsedMs: 2020, atMs: at - 5000, returned: false };
  const options = { scope: "startup" };
  const result = await read(
    [{ ...row, faults: [slow, { ...slow, atMs: at - 3000, elapsedMs: 4050, returned: true }] }],
    options,
  );
  assert.equal(result.level, "boundary");
  assert.match(result.detail, /4050.*已返回/);
  assert.equal(await read([{ ...row, faults: [{ ...slow, elapsedMs: 1 }] }], options), undefined);
});
