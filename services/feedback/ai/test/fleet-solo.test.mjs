// An offline standby must not block a verified upgrade or later promote stale code or data.
import test from "node:test";
import assert from "node:assert/strict";
import { step, ttl, Election } from "../fleet/witness.mjs";
import { authorized } from "../fleet/log.mjs";
import { DatabaseSync } from "node:sqlite";
const a = "a".repeat(40),
  b = "b".repeat(40),
  c = "c".repeat(40);
const beat = (node, extra = {}) => ({
  node,
  session: node.repeat(8),
  running: a,
  ready: a,
  epoch: 1,
  cursor: 2,
  ...extra,
});
const mini = (extra = {}) => beat("mini", { ready: b, forwardFrom: a, ...extra });
function initial() {
  let s = step(null, beat("mini", { epoch: 0 }), 0);
  return step(s, beat("book"), 1);
}
const offline = 2 * ttl + 1;
function drain() {
  let s = initial();
  for (let t = 10000; t < offline; t += 10000) s = step(s, mini(), t);
  return step(s, mini(), offline);
}
test("an offline standby permits a forward release only after two leases and a matching drain", () => {
  const s = drain();
  assert.equal(s.drain, true);
  assert.equal(s.release, a);
  assert.equal(step(s, mini({ ready: c, drained: true }), offline + 1).release, a);
  assert.equal(step(s, mini({ session: c, drained: true }), offline + 1).release, a);
  assert.equal(step(s, mini({ drained: true }), offline + ttl + 1).release, a);
  assert.equal(step(s, mini({ drained: true, forwardFrom: b }), offline + 1).release, a);
  const back = step(s, beat("book"), offline + 2);
  assert.equal(step(back, mini({ drained: true }), offline + 3).drain, false);
  const cut = step(s, mini({ drained: true }), offline + 1);
  assert.equal(cut.release, b);
  assert.equal(cut.owner, null);
  assert.equal(authorized(cut, "mini", mini().session, 1, offline + 2), false);
  assert.equal(step(cut, beat("book"), offline + 2).owner, null);
  const live = step(cut, mini({ running: b, session: c }), offline + 2);
  assert.equal(live.owner, "mini");
  assert.equal(step(live, beat("book"), offline + ttl + 3).owner, null);
  const restored = step(live, mini({ running: b, session: c, failed: true }), offline + 3);
  assert.equal(restored.release, a);
  assert.equal(restored.rejected, b);
  assert.equal(step(restored, mini(), offline + 4).drain, false);
});
test("no stale ready, behind cursor, or unapproved legacy single-node promotion", () => {
  const s = drain();
  for (const extra of [{ forwardFrom: undefined }, { forwardFrom: c }, { observe: true }, { cursor: 1 }]) {
    assert.equal(step(s, mini({ ...extra, drained: true }), offline + 1, 2).drain, false);
  }
  const legacy = mini({ forwardFrom: undefined });
  const approved = step(s, legacy, offline + 1, 2, b);
  assert.equal(approved.drain, true);
  assert.equal(step(approved, { ...legacy, drained: true }, offline + 2, 2, b).release, b);
  assert.equal(step(s, mini({ drained: true, forwardFrom: undefined }), offline + 1, 2, c).release, a);
});
test("a returning host needs both the released build and the full journal before it may take over", async (t) => {
  const d = new DatabaseSync(":memory:");
  t.after(() => d.close());
  const storage = {
    get: () => storage.state,
    put: (_, s) => (storage.state = s),
    transactionSync: (f) => f(),
    sql: {
      exec: (q, ...args) => d.prepare(q).all(...args.map((x) => (x instanceof ArrayBuffer ? new Uint8Array(x) : x))),
    },
  };
  const obj = new Election({ storage, blockConcurrencyWhile: (f) => f() });
  const send = async (r) =>
    (await obj.fetch(new Request("https://test", { method: "POST", body: JSON.stringify(r) }))).json();
  await send(beat("mini", { cursor: 0, epoch: 0 }));
  for (let i = 0; i < 2; i++) {
    const res = await obj.fetch(
      new Request("https://test", {
        method: "POST",
        headers: {
          "x-log": "append",
          "x-host": "mini",
          "x-session": mini().session,
          "x-epoch": "1",
          "x-index": String(i),
          "x-id": String(i).repeat(64),
        },
        body: "frame",
      }),
    );
    assert.equal(res.status, 200);
  }
  storage.state = drain();
  storage.state.expires = Date.now() + ttl;
  const cut = await send(mini({ drained: true }));
  assert.equal(cut.release, b);
  assert.equal((await send(beat("book", { cursor: 1, running: b }))).owner, null);
  assert.equal((await send(beat("book", { cursor: 2, running: a }))).owner, null);
  const live = await send(beat("book", { running: b, ready: a }));
  assert.equal(live.owner, "book");
  assert.equal(live.drain, false);
});
test("a cancelled or superseded drain requires a new stop before the next release", () => {
  let s = drain();
  for (let i = 1; i <= 3; i++) {
    s = step(s, mini({ ready: c, drained: true }), offline + i);
    assert.equal(s.release, a);
    assert.equal(s.drain, false);
  }
  s = step(s, mini({ ready: c }), offline + 4);
  assert.equal(s.drain, true);
  s = step(s, mini({ ready: c, drained: true }), offline + 5);
  assert.equal(s.release, c);
});
test("a second release cannot replace the last good rollback point during probation", () => {
  let s = step(drain(), mini({ drained: true }), offline + 1);
  const newer = mini({ session: c, running: b, forwardFrom: b, ready: c });
  s = step(s, newer, offline + 2);
  assert.equal(s.drain, false);
  for (let t = 10000; t <= 180000; t += 10000) s = step(s, newer, offline + t);
  assert.equal(s.previous, a);
  assert.equal(step(s, newer, offline + 180002).drain, true);
});
test("legacy state with no peer starts the absence timer only once", () => {
  let s = initial();
  delete s.acquired;
  delete s.peers.book;
  for (let t = 1; t < offline; t += 10000) {
    s = step(s, mini(), t);
    assert.equal(s.drain, false);
  }
  assert.equal(step(s, mini(), offline).drain, true);
});
