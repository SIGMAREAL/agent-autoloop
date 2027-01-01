// Prevent extra success gates, retry inflation, UTC day mistakes and invented OS versions.
import test from "node:test";
import assert from "node:assert/strict";
import { newUserDragReport } from "../new-user-drag.mjs";

const at = "2026-12-04T04:00:00Z";
const user = (id, createdAt = "2026-12-03T16:00:00Z") => ({ id, createdAt });
const session = (userId, deviceId, petName, createdAt = "2026-12-04T01:00:00Z") => ({
  userId,
  deviceId,
  petName,
  localPetId: petName,
  createdAt,
});
const drag = (id, deviceId, receivedAt = "2026-12-04T02:00:00Z") => ({ id, deviceId, receivedAt, petId: null });

test("Shanghai creation day excludes yesterday, future and flagged tests", () => {
  const result = newUserDragReport({
    at,
    users: [
      user("yes"),
      user("yes"),
      user("yesterday", "2026-12-03T15:59:59Z"),
      user("future", "2026-12-05T01:00:00Z"),
      { ...user("test"), isTest: true },
    ],
    sessions: [],
    drags: [],
    identities: [],
  });
  assert.equal(result.date, "2026-12-04");
  assert.deepEqual(result.summary, { newUsers: 1, withDrag: 0, withoutDrag: 1 });
  assert.equal(result.rows[0].pet, "未创建");
  assert.equal(result.rows[0].os, "未上报");
});

test("device drag after creation is sufficient with null pet_id; retries, users and repeated events are deduplicated", () => {
  const result = newUserDragReport({
    at,
    users: [user("a"), user("b")],
    sessions: [
      session("a", "d1", "猫"),
      session("a", "d1", "猫", "2026-12-04T01:30:00Z"),
      session("a", "d2", "另一只"),
      session("b", "d3", "待看"),
    ],
    drags: [
      drag("pre", "d1", "2026-12-04T00:30:00Z"),
      drag("one", "d1"),
      drag("one", "d1"),
      drag("unrelated", "other"),
      drag("later", "d1", "2026-12-04T05:00:00Z"),
    ],
    identities: [{ deviceId: "d1", osVersion: "15.7.3", platform: "macos", appVersion: "0.1.103" }],
  });
  assert.deepEqual(result.summary, { newUsers: 2, withDrag: 1, withoutDrag: 1 });
  assert.equal(result.rows.length, 3);
  const row = result.rows.find((x) => x.pet === "猫");
  assert.equal(row.dragCount, 1);
  assert.equal(row.os, "macOS 15.7.3");
  assert.equal(row.app, "0.1.103");
  assert.equal(row.lastDragAt, "2026-12-04T02:00:00Z");
  assert.equal(row.createdAt, "2026-12-04T01:00:00Z");
  assert.ok(result.rows.every((x) => !["a", "b"].includes(x.user)));
  assert.match(result.text, /开始创建 2 人，创建成功 1 人，暂未确认 1 人/);
  assert.match(result.text, /宠物.*系统版本.*APP.*创建成功/);
  assert.match(result.text, /是（拖拽 1 次）/);
  assert.match(result.text, /待看.*暂未确认/);
});

test("name and no-drag followups retain reported OS and never infer failures from missing drag", () => {
  const snapshot = {
    at,
    users: [user("a")],
    sessions: [session("a", "d", "DemoKitten")],
    drags: [],
    identities: [{ deviceId: "d", osVersion: "Windows 11，28000", appVersion: "0.1.104", platform: "windows" }],
  };
  const result = newUserDragReport(snapshot, { petName: "dEMOkITTEN", onlyWithoutDrag: true });
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].os, "Windows 11，28000");
  assert.match(result.text, /最后拖拽.*无/);
  assert.doesNotMatch(result.text, /失败|白底|截图|Native ready|completed/);
  assert.equal(newUserDragReport(snapshot, { petName: "不存在" }).rows.length, 0);
});

test("today's creator can register earlier; named followups preserve the creation cohort", () => {
  const result = newUserDragReport(
    {
      at,
      users: [user("new"), { ...user("old"), registeredAt: "2026-12-01T00:00:00Z" }],
      sessions: [session("old", "d", "旧账号新宠物")],
      drags: [drag("x", "d")],
      identities: [{ deviceId: "d", platform: "windows", osVersion: "11 (28000)" }],
    },
    { petName: "旧账号新宠物" },
  );
  assert.deepEqual(result.summary, { newUsers: 2, withDrag: 1, withoutDrag: 1 });
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].newUser, true);
  assert.equal(result.rows[0].dragCount, 1);
  assert.equal(result.rows[0].os, "Windows 11 (28000)");
});

test("name lookup cannot change deduplicated creation totals; uncreated users still show reported device identity", () => {
  const result = newUserDragReport(
    {
      at,
      users: [user("same"), user("same", "2026-12-01T00:00:00Z")],
      sessions: [],
      devices: [{ userId: "same", deviceId: "d" }],
      drags: [drag("x", "d")],
      identities: [{ deviceId: "d", osVersion: "15.7.3", appVersion: "0.1.103", platform: "macos" }],
    },
    { petName: "未创建" },
  );
  assert.deepEqual(result.summary, { newUsers: 1, withDrag: 0, withoutDrag: 1 });
  assert.equal(result.rows[0].os, "macOS 15.7.3");
  assert.equal(result.rows[0].dragCount, 0);
});

test("who has no drag filters people consistently, while same-named pet instances remain separate", () => {
  const snapshot = {
    at,
    users: [user("a"), user("b")],
    sessions: [
      { ...session("a", "d1", "同名"), localPetId: "pet-one" },
      { ...session("a", "d1", "同名", "2026-12-04T03:00:00Z"), localPetId: "pet-two" },
      session("b", "d3", "另一位"),
    ],
    drags: [drag("one", "d1")],
    identities: [],
  };
  assert.equal(newUserDragReport(snapshot).rows.length, 3);
  const result = newUserDragReport(snapshot, { onlyWithoutDrag: true });
  assert.deepEqual(result.summary, { newUsers: 2, withDrag: 1, withoutDrag: 1 });
  assert.deepEqual(
    result.rows.map((r) => r.pet),
    ["另一位"],
  );
});
