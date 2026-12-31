// Guard arbitrary date ranges, channel attribution and read-only raw query boundaries.
import test from "node:test";
import assert from "node:assert/strict";
import { queryWindow, newUserDragReport, statsWindow } from "../new-user-drag.mjs";
import { validateReadQuery } from "../production-data.mjs";

for (const [name, sql] of [
  ["escape string", String.raw`SELECT E'\' ') original_query) q; COMMIT; SELECT * FROM (SELECT * FROM (SELECT 1 -- '`],
  [
    "nested comment",
    "SELECT 1 /* a /* b */ ' */ ) original_query) q; COMMIT; SELECT * FROM (SELECT * FROM (SELECT 1 -- '",
  ],
  [
    "dollar identifier",
    "SELECT 1 AS foo$tag$) original_query) q; COMMIT; SELECT * FROM (SELECT * FROM (SELECT 1 -- $tag$",
  ],
])
  test(`raw ${name} cannot escape the guarded read-only statement`, () => {
    assert.throws(() => validateReadQuery(sql), /read_query_required/);
  });

const at = "2026-12-04T04:00:00Z";
test("seven calendar days include the current partial day in Shanghai, not seven 24h periods", () => {
  const now = "2026-12-28T16:05:00.000Z";
  assert.deepEqual(statsWindow({ days: 7 }, now), { from: "2026-12-22T16:00:00.000Z", to: now });
  assert.deepEqual(
    statsWindow({ from: "2026-12-03", to: "2026-12-08" }, now),
    queryWindow({ from: "2026-12-03", to: "2026-12-08" }, now),
  );
  assert.throws(() => statsWindow({ days: 0 }, now), /invalid_date_range/);
});
test("inclusive China dates become a half-open range; exact timestamps preserve hour boundaries", () => {
  assert.deepEqual(queryWindow({ from: "2026-12-01", to: "2026-12-03" }, at), {
    from: "2026-11-30T16:00:00.000Z",
    to: "2026-12-03T16:00:00.000Z",
  });
  assert.deepEqual(queryWindow({ from: "2026-12-03T23:00:00+08:00", to: "2026-12-04T01:00:00+08:00" }, at), {
    from: "2026-12-03T15:00:00.000Z",
    to: "2026-12-03T17:00:00.000Z",
  });
  assert.throws(() => queryWindow({ from: "2026-02-30" }, at), /invalid_date_range/);
});

test("historical reports and channel filters count users within the selected scope without guessing a channel", () => {
  const snapshot = {
    at,
    users: [
      { id: "a", createdAt: "2026-12-02T00:00:00Z" },
      { id: "b", createdAt: "2026-12-02T01:00:00Z" },
    ],
    sessions: [
      { userId: "a", deviceId: "d1", localPetId: "p1", petName: "官网猫", createdAt: "2026-12-02T00:00:00Z" },
      { userId: "b", deviceId: "d2", localPetId: "p2", petName: "商店猫", createdAt: "2026-12-02T01:00:00Z" },
    ],
    drags: [{ id: "x", deviceId: "d1", receivedAt: "2026-12-02T02:00:00Z" }],
    identities: [
      { deviceId: "d1", distribution: "website", appVersion: "0.1.103" },
      { deviceId: "d2", distribution: "app-store", runtimeChannel: "latest", appVersion: "0.1.103" },
    ],
  };
  const range = { from: "2026-12-01", to: "2026-12-03" };
  assert.deepEqual(newUserDragReport(snapshot, range).summary, { newUsers: 2, withDrag: 1, withoutDrag: 1 });
  const store = newUserDragReport(snapshot, { ...range, channel: "应用商店" });
  assert.deepEqual(store.summary, { newUsers: 1, withDrag: 0, withoutDrag: 1 });
  assert.equal(store.rows[0].channel, "应用商店");
  assert.match(store.text, /渠道/);
  snapshot.identities[1].distribution = "";
  assert.equal(newUserDragReport(snapshot, range).rows.find((r) => r.pet === "商店猫").channel, "未上报");
});

test("a period end excludes creations and drags at its exact boundary", () => {
  const r = newUserDragReport(
    {
      at,
      users: [
        { id: "a", createdAt: "2026-12-02T00:00:00Z" },
        { id: "b", createdAt: "2026-12-03T16:00:00Z" },
      ],
      sessions: [{ userId: "a", deviceId: "d", localPetId: "p", petName: "猫", createdAt: "2026-12-02T00:00:00Z" }],
      drags: [{ id: "end", deviceId: "d", receivedAt: "2026-12-03T16:00:00Z" }],
      identities: [],
    },
    { from: "2026-12-01", to: "2026-12-03" },
  );
  assert.deepEqual(r.summary, { newUsers: 1, withDrag: 0, withoutDrag: 1 });
  assert.equal(r.rows[0].pet, "猫");
});

test("server aggregates preserve drag counts and last time without transferring every raw event", () => {
  const r = newUserDragReport({
    at,
    users: [{ id: "a", createdAt: "2026-12-04T01:00:00Z" }],
    sessions: [{ userId: "a", deviceId: "d", localPetId: "p", petName: "猫", createdAt: "2026-12-04T01:00:00Z" }],
    dragStats: [{ userId: "a", deviceId: "d", petKey: "p", count: 50000, lastAt: "2026-12-04T03:00:00Z" }],
    identities: [{ deviceId: "d", distribution: "website" }],
  });
  assert.equal(r.rows[0].dragCount, 50000);
  assert.equal(r.rows[0].lastDragAt, "2026-12-04T03:00:00Z");
  assert.deepEqual(r.summary, { newUsers: 1, withDrag: 1, withoutDrag: 0 });
});

test("raw queries accept SELECT/WITH and quoted text, reject writes and multiple commands", () => {
  assert.equal(
    validateReadQuery("-- analyst question\nSELECT 1 AS value -- trailing comment"),
    "-- analyst question\nSELECT 1 AS value -- trailing comment",
  );
  assert.equal(
    validateReadQuery(" SELECT count(*) FROM public.petwins_creation_sessions; "),
    "SELECT count(*) FROM public.petwins_creation_sessions",
  );
  assert.equal(
    validateReadQuery("WITH x AS (SELECT 'delete;drop' AS text) SELECT * FROM x"),
    "WITH x AS (SELECT 'delete;drop' AS text) SELECT * FROM x",
  );
  for (const sql of [
    "DELETE FROM public.petwins_users",
    "SELECT 1; COMMIT",
    "WITH x AS (DELETE FROM public.petwins_users RETURNING *) SELECT * FROM x",
    "\\! whoami",
  ])
    assert.throws(() => validateReadQuery(sql), /read_query_required/);
});
