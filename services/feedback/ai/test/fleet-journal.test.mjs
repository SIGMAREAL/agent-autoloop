// A crash between completing work and replication must not discard a receipt or allow an old leader to overwrite it.
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { randomBytes } from "node:crypto";
import { logStore } from "../fleet/log.mjs";
import { seal, unseal } from "../../../../scripts/fleet/journal.mjs";
import { openView, commit } from "../../../../kernel/store.ts";
import { delta, replay } from "../../../../scripts/fleet/facts.mjs";
function store() {
  const db = new DatabaseSync(":memory:");
  const sql = { exec: (q, ...v) => db.prepare(q).all(...v) };
  return logStore(sql);
}
test("redelivery after lost acknowledgement commits once and refuses stale writes", () => {
  const s = store(),
    a = randomBytes(2000000),
    b = randomBytes(36);
  assert.equal(s.tip(), 0);
  assert.equal(s.append(0, "a", a), 1);
  assert.equal(s.append(0, "a", a), 1);
  assert.throws(() => s.append(0, "b", b));
  assert.deepEqual(Buffer.from(s.read(1)), a);
  assert.equal(s.append(1, "b", b), 2);
  s.trim(1);
  assert.deepEqual(Buffer.from(s.read(1)), a);
  s.trim(2);
  assert.throws(() => s.read(1));
  assert.equal(s.tip(), 2);
});
test("the cloud sees ciphertext only; reordered or corrupted batches cannot be applied", () => {
  const k = randomBytes(32),
    m = { value: "a private message" },
    data = seal(k, 7, m);
  assert.ok(!data.includes(m.value));
  assert.deepEqual(unseal(k, 7, data), m);
  assert.throws(() => unseal(k, 6, data));
  data[17] ^= 1;
  assert.throws(() => unseal(k, 7, data));
});
test("a receipt replicated after local commit can be applied again safely but a fork is rejected", () => {
  const db = new DatabaseSync(":memory:");
  const view = openView(db, "v");
  const rows = [1, 2].map((seq) => ({ seq, at: "2027-01-01T00:00:00Z", type: "finish", changes: [] }));
  commit(db, view, () => rows);
  const chunk = delta(db, 0);
  replay(db, chunk);
  assert.equal(openView(db, "v").seq, 2);
  chunk.rows[0].type = "claim";
  assert.throws(() => replay(db, chunk), /divergent/);
});
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJournal } from "../../../../scripts/fleet/journal.mjs";
import { Election } from "../fleet/witness.mjs";
test("two hosts reconcile the original receipt and inbox after an interrupted append, then reverse roles", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "fleet-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const secret = randomBytes(32);
  const q = store();
  let lost = true;
  async function exchange(op, i, epoch, data) {
    if (op === "read") return Buffer.from(q.read(i));
    q.append(i, data.toString("base64").slice(0, 64), data);
    if (lost) {
      lost = false;
      throw Error("dropped");
    }
  }
  function host(n) {
    const base = join(root, n),
      home = base,
      db = join(base, "hub.db");
    const folder = join(home, ".local/state/petwins-feedback-ai/slack/incoming");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(base, "master.key"), secret);
    const d = new DatabaseSync(db);
    openView(d, "v");
    d.close();
    copyFileSync(db, join(base, "seed.db"));
    return { base, home, db, folder };
  }
  function insert(h, n) {
    const db = new DatabaseSync(h.db);
    commit(db, openView(db, "v"), () => [{ seq: n, type: "finish", at: "2027-01-01T13:01:00Z", changes: [] }]);
    db.close();
  }
  const a = host("book"),
    b = host("mini");
  const open = (h) => createJournal(h, "session", () => 1, exchange);
  const book = open(a),
    mini = open(b);
  insert(a, 1);
  writeFileSync(join(a.folder, "in.json"), "payload");
  await assert.rejects(book.flush(), /dropped/);
  assert.equal(q.tip(), 1);
  await mini.catchUp(1);
  assert.equal(mini.position(), 1);
  assert.equal(readFileSync(join(b.folder, "in.json"), "utf8"), "payload");
  await open(a).flush();
  assert.equal(q.tip(), 1);
  insert(b, 2);
  rmSync(join(b.folder, "in.json"));
  await mini.flush();
  const restarted = open(a);
  await restarted.catchUp(2);
  assert.equal(restarted.position(), 2);
  assert.throws(() => readFileSync(join(a.folder, "in.json")), /ENOENT/);
  await restarted.flush();
  assert.equal(q.tip(), 2);
});
test("witness fences a partitioned writer and blocks promotion until the standby has replayed the queue", async () => {
  const d = new DatabaseSync(":memory:");
  const storage = {
    get: () => storage.state,
    put: (_, s) => (storage.state = s),
    transactionSync: (f) => f(),
    sql: {
      exec: (q, ...args) => d.prepare(q).all(...args.map((x) => (x instanceof ArrayBuffer ? new Uint8Array(x) : x))),
    },
  };
  const object = new Election({ storage, blockConcurrencyWhile: (f) => f() });
  const a = "a".repeat(40),
    b = "b".repeat(40);
  async function pulse(node, cursor) {
    const input = { node, cursor, epoch: 0, running: a, ready: a, session: node === "mini" ? b : a };
    return (await object.fetch(new Request("https://test", { method: "POST", body: JSON.stringify(input) }))).json();
  }
  const append = () =>
    object.fetch(
      new Request("https://test", {
        method: "POST",
        headers: {
          "x-log": "append",
          "x-host": "book",
          "x-index": "0",
          "x-epoch": "1",
          "x-session": a,
          "x-id": "a".repeat(64),
        },
        body: "test",
      }),
    );
  assert.equal((await pulse("book", 0)).owner, "book");
  assert.equal((await append()).status, 200);
  // During the first rollout the old standby can miss the cutover heartbeat.
  const legacy = await object.fetch(
    new Request("https://test", {
      method: "POST",
      body: JSON.stringify({ node: "mini", running: b, ready: a, session: b, epoch: 1 }),
    }),
  );
  assert.deepEqual(await legacy.json(), { release: a });
  assert.equal(storage.state.owner, "book");
  assert.equal(storage.state.peers.mini, undefined);
  storage.state.expires = 0;
  assert.equal((await pulse("mini", 0)).owner, null);
  assert.equal((await pulse("mini", 1)).owner, "mini");
  assert.equal((await append()).status, 409);
  d.close();
});
import { verifiedReceipt } from "../../../../scripts/fleet/reconcile.mjs";
import { digest } from "../../../../kernel/credentials.ts";
test("only the same attempt and a byte-identical completion can repair an unknown run", () => {
  const run = {
    state: "unknown",
    agent: "a",
    id: 6,
    issued: "run-id",
    claimed_at: "2026-01-01",
    rule: "notify",
    created_at: "at",
    rules_version: "one",
  };
  const result = { outcome: "done", summary: "sent zero" };
  const past = {
    ...run,
    state: "done",
    last_issued: run.issued,
    summary: result.summary,
    last_result: digest(JSON.stringify(result)),
  };
  assert.deepEqual(verifiedReceipt(run, past), result);
  for (const different of [
    { summary: "sent seven" },
    { last_issued: "other" },
    { agent: "b" },
    { state: "cancelled" },
    { id: 7 },
  ])
    assert.equal(verifiedReceipt(run, { ...past, ...different }), null);
});
