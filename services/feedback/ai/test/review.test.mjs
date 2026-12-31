// The morning report must not leak conversation contents or drop earlier tools.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { beginActivity } from "../activity.mjs";
import { signals, day, follow, report, store, confirm } from "../review.mjs";
test("legacy activity survives and subsequent calls append their own duration and result", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(
    "create table feedback_activity(id text primary key, tool text);insert into feedback_activity values('a','old')",
  );
  const finish = beginActivity(db, ["a"], "read_feedback"),
    second = beginActivity(db, ["a"], "create_issue");
  second("failed");
  finish("ok");
  const rows = db.prepare("select * from feedback_activity order by rowid").all();
  assert.deepEqual(
    rows.map((x) => x.result),
    ["legacy", "ok", "failed"],
  );
  assert.ok(rows[2].elapsed >= 0);
});
test("Shanghai observation days and tentative signals do not expose evidence or trigger issues", async () => {
  assert.equal(day(Date.parse("2026-12-31T16:01Z")), "2027-01-01");
  const db = store(":memory:");
  const stats = signals([
    { id: "private", text: "看不懂，请重查 secret@example.com", elapsed: 90000, failed: true, tools: [] },
  ]);
  assert.equal(stats.unclear.length, 1);
  assert.equal(stats.slow.length, 1);
  assert.ok(!JSON.stringify(report("today", stats, [])).includes("secret"));
  let writes = 0;
  const api = async (method) => {
    if (method === "POST") {
      writes++;
      return { number: 123, state: "open" };
    }
    return { items: [], total_count: 0, number: 123, state: "open" };
  };
  await follow(db, api);
  assert.equal(writes, 0);
  assert.throws(() => confirm(db, "unclear", "invalid", "problem"));
  db.prepare("insert into evidence values(?,?,?,?)").run("today", "unclear", "private", 1);
  confirm(db, "unclear", "private", "preference");
  await follow(db, api);
  assert.equal(writes, 0);
  confirm(db, "unclear", "private", "problem");
  await follow(db, api);
  await follow(db, api);
  assert.equal(writes, 1);
});
test("distinct scenarios in one category track independently and a rejected issue can retry", async () => {
  const db = store(":memory:");
  db.prepare("insert into evidence values(?,?,?,?)").run("today", "slow", "ref", 1);
  for (const scenario of ["statistics", "assets", "statistics"]) confirm(db, "slow", "ref", "problem", scenario);
  assert.throws(() => confirm(db, "slow", "ref", "problem", "test@example.com"));
  let n = 0;
  const api = async (method, path, data) => {
    if (method === "GET")
      return path === "search/issues"
        ? { items: [], total_count: 0 }
        : { number: Number(path.split("/").pop()), state: "closed" };
    if (n++ === 0) throw Object.assign(Error("rejected"), { outcome: "rejected" });
    assert.match(data.body, /预期/);
    return { number: n, state: "open" };
  };
  await assert.rejects(follow(db, api));
  await follow(db, api);
  await follow(db, api);
  assert.equal(n, 3);
  assert.equal(db.prepare("select count(distinct issue) as n from cases where state='closed'").get().n, 2);
});
test("report refresh keeps today's references and retires expired private evidence", async () => {
  const { record } = await import("../review.mjs");
  const db = store(":memory:"),
    items = [{ id: "a", elapsed: 65000, text: "", tools: [] }];
  const { ref } = record(db, "2027-01-01", items).slow[0];
  confirm(db, "slow", ref, "problem", "reply");
  record(db, "2027-01-01", items);
  assert.equal(db.prepare("select ref from cases").get().ref, ref);
  record(db, "2027-01-31", []);
  assert.equal(db.prepare("select ref from cases").get().ref, null);
});
