// The listener must survive reconnects without polling, granting access or losing an event during catch-up.
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { subscribe } from "../../../notifications/wecom-listener.mjs";
import { setImmediate as tick } from "node:timers/promises";
class Client extends EventEmitter {
  async connect() {
    this.online = true;
  }
  async query(sql) {
    assert.equal(this.online, true);
    assert.equal(sql, "LISTEN petwins_wecom_delivery");
    this.listening = true;
  }
  async end() {
    this.closed = true;
  }
  pulse() {
    this.emit("notification", { channel: "petwins_wecom_delivery", payload: "" });
  }
}
test("listen first, coalesce in-flight bursts, ignore payloads and stop on disconnect", async () => {
  const client = new Client(),
    ac = new AbortController();
  let release,
    n = 0;
  const task = subscribe(
    client,
    async () => {
      assert(client.listening);
      if (++n === 1) await new Promise((r) => (release = r));
    },
    ac.signal,
  );
  await tick();
  client.pulse();
  client.pulse();
  release();
  await tick();
  assert.equal(n, 2);
  client.emit("notification", { channel: "petwins_wecom_delivery", payload: "fake" });
  await tick();
  assert.equal(n, 2);
  client.emit("end");
  await assert.rejects(task, /disconnected/);
  assert(client.closed);
});
test("failure ends subscription for reconnect, shutdown closes cleanly", async () => {
  const c = new Client(),
    ac = new AbortController();
  await assert.rejects(
    subscribe(
      c,
      async () => {
        throw Error("revoked");
      },
      ac.signal,
    ),
    /revoked/,
  );
  assert(c.closed);
  const next = new Client();
  let n = 0;
  const task = subscribe(
    next,
    async () => {
      n++;
    },
    ac.signal,
  );
  await tick();
  assert.equal(n, 1);
  ac.abort();
  await task;
  assert(next.closed);
});
test("backlog pages with identical microsecond timestamps resume after a disconnect", async () => {
  const { store } = await import("../review.mjs");
  const { observeDeliveries } = await import("../review-deliveries.mjs");
  const db = store(":memory:");
  const at = new Date().toISOString().replace("Z", "123+00:00");
  const row = (i) => ({
    channel: "wechat_work",
    task_id: "t" + i,
    id: "00000000-0000-0000-0000-" + String(i).padStart(12, "0"),
    created_at: at,
    status: "success",
  });
  const batch = Array.from({ length: 1000 }, (_, i) => row(i));
  let offline = true;
  async function page({ sql }) {
    if (!sql.includes(row(999).id)) return { complete: false, rows: batch };
    assert(sql.includes(at));
    if (offline) throw Error("disconnected");
    return { complete: true, rows: [row(1000)] };
  }
  await assert.rejects(observeDeliveries(db, page), /disconnected/);
  offline = false;
  assert.equal(await observeDeliveries(db, page), 1001);
  assert.equal(db.prepare("select count(*) n from review_stream").get().n, 1001);
  db.close();
});
