import { test } from "node:test";
import assert from "node:assert/strict";
import { readFailureTrail } from "../bug-failure-trail.mjs";
const sid = "app-session-diagnostic-read";
const anchor = Date.now();
const row = (seq, event = "ordinary.action_failed", overrides = {}) =>
  Object.assign([sid, sid, anchor - 1000 + seq, seq, event, "inventory.open", 1, "attempt", "operation"], overrides);
const read = (results) =>
  readFailureTrail(sid, anchor, "owner", async (sql) => {
    assert.match(sql, /properties\.\$session_id=/);
    assert.match(sql, /distinct_id='owner'/);
    assert.match(sql, /analytics_source='app'/);
    assert.doesNotMatch(sql, /diagnostic_id|diagnostic_trail/);
    return { results };
  });
test("native sequence yields at most six recent steps without carrying identifiers", async () => {
  const events = Array.from({ length: 8 }, (_, i) => row(i + 1, "ordinary.screen_viewed", { 8: null }));
  const result = await read([...events, row(9), row(9)]);
  assert.deepEqual(result, [
    [sid, anchor - 991, "inventory.open", "4:Screen>5:Screen>6:Screen>7:Screen>8:Screen>9:Failed"],
  ]);
});
test("actor, attempt, action, expiry, and identify boundaries cannot contaminate a trail", async () => {
  const start = "ordinary.action_started";
  for (const prior of [
    row(1, start, { 2: anchor - 125000 }),
    row(1, start, { 6: 0 }),
    row(1, start, { 7: "other" }),
    row(1, start, { 8: "other" }),
  ])
    assert.equal((await read([prior, row(2)]))[0][3], "2:Failed");
  assert.equal(
    (await read([row(1, start), row(2, "$identify"), row(3, "onboarding_error", { 5: null, 8: null })]))[0][3],
    "3:Error",
  );
});
test("reject malformed, conflicting, truncated or unrelated events", async () => {
  for (const rows of [
    [row(1), row(1, "ordinary.action_completed")],
    [row(2), row(1)],
    Array(501).fill(row(1)),
    ...[
      { 0: "other" },
      { 1: "other" },
      { 2: anchor + 1 },
      { 3: 0 },
      { 4: "ordinary.action_started" },
      { 6: 0 },
      { 8: null },
    ].map((o) => [row(1, undefined, o)]),
  ])
    assert.deepEqual(await read(rows), []);
  assert.deepEqual(await readFailureTrail(sid, anchor, "'oops", null), []);
});
