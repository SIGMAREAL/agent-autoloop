// A restart, a failed patch or a recovered creation must not produce a second card.
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { pollCreations, creationView } from "../creation-notices.mjs";
const start = Date.parse("2026-01-01T16:00:00Z");
const pet = {
  session_id: "one",
  created_at: new Date(start + 1000).toISOString(),
  pet_name: "小猫",
  status: "running",
  os: "15",
  platform: "macOS",
  app_version: "1.0",
};
const pin = "a".repeat(64);
function fixture(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const sent = [];
  let now = start;
  const poll = (
    items,
    send = async (msg) => {
      sent.push(msg);
      return msg.ref || "first";
    },
  ) =>
    pollCreations({
      db,
      pin,
      send,
      read: async () => ({ complete: true, readOnly: true, rows: [{ cutoff: (now += 30000), items }] }),
    });
  return { db, poll, sent };
}
test("activation skips history, later polls deduplicate and update the same card after recovery", async (t) => {
  const { poll, sent } = fixture(t);
  await poll([pet]);
  assert.equal(sent.length, 0);
  const current = { ...pet, created_at: new Date(start + 31000).toISOString() };
  await poll([current]);
  await poll([current]);
  await poll([{ ...current, status: "failed" }]);
  await poll([{ ...current, status: "completed" }]);
  assert.deepEqual(
    sent.map((s) => [s.ref, s.tone]),
    [
      [null, "info"],
      ["first", "error"],
      ["first", "success"],
    ],
  );
  assert.match(sent[2].view.title, /云端创建完成/);
  assert.match(JSON.stringify(sent[0].view), /2026-01-02 00:00:31/);
});
test("a failed update keeps the original receipt and checkpoint", async (t) => {
  const { db, poll, sent } = fixture(t);
  await poll([]);
  const current = { ...pet, created_at: new Date(start + 31000).toISOString() };
  await poll([current]);
  const done = { ...current, status: "completed" };
  const before = db.prepare("SELECT cursor FROM watch").get();
  await assert.rejects(
    poll([done], async () => {
      throw Error("busy");
    }),
  );
  assert.deepEqual(db.prepare("SELECT cursor FROM watch").get(), before);
  await poll([done]);
  assert.equal(sent[1].ref, "first");
});
test("missing send receipt retries the same key, fast failures skip fake progress", async (t) => {
  const { poll, sent } = fixture(t);
  await poll([]);
  const failed = { ...pet, created_at: new Date(start + 31000).toISOString(), status: "failed" };
  let key;
  await assert.rejects(
    poll([failed], async (m) => {
      key = m.key;
      throw Error("network");
    }),
  );
  await poll([failed]);
  assert.equal(sent[0].key, key);
  assert.equal(sent[0].tone, "error");
});
test("state cannot be repurposed for another recipient or advanced by an incomplete read", async (t) => {
  const { db, poll } = fixture(t);
  await poll([]);
  await assert.rejects(pollCreations({ db, pin: "b".repeat(64) }), /binding/);
  await assert.rejects(pollCreations({ db, pin, read: async () => ({ complete: false }) }), /query/);
});
test("missing telemetry is not inferred and raw identifiers stay off the card", () => {
  const view = creationView({ ...pet, os: null, user_id: "private-data", session_id: "private-data" }).view;
  assert.match(JSON.stringify(view), /未上报/);
  assert.doesNotMatch(JSON.stringify(view), /private-data/);
});
test("an old unconfirmed send cannot duplicate a card or hold newer notifications back", async (t) => {
  const { db, poll, sent } = fixture(t);
  await poll([]);
  const current = { ...pet, created_at: new Date(start + 31000).toISOString() };
  await assert.rejects(
    poll([current], async () => {
      throw Error("lost");
    }),
  );
  db.exec("UPDATE cards SET attempt=0");
  const result = await poll([current, { ...current, session_id: "another" }]);
  assert.equal(result.held, 1);
  assert.equal(sent.length, 1);
  assert.equal(db.prepare("SELECT cursor FROM watch").get().cursor, result.cutoff);
});
test("a deduplicated send only recovers the receipt, so patch with the latest status", async (t) => {
  const { poll } = fixture(t);
  await poll([]);
  const current = { ...pet, created_at: new Date(start + 31000).toISOString() };
  const completed = { ...current, status: "completed" };
  let shown,
    attempts = 0;
  async function deliver({ ref, tone }) {
    if (!ref) {
      if (!shown) {
        shown = tone;
        throw Error("receipt lost");
      }
      return "existing";
    }
    assert.equal(ref, "existing");
    if (!attempts++) throw Error("busy");
    shown = tone;
    return ref;
  }
  await assert.rejects(poll([current], deliver));
  await assert.rejects(poll([completed], deliver));
  await poll([completed], deliver);
  assert.equal(shown, "success");
});
