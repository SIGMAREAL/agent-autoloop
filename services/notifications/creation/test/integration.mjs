// Guard against historical replay, false account-sync alerts, skipped revisions and duplicate cards after restart.
import assert from "node:assert/strict";
import pg from "pg";
import { listen } from "../worker.mjs";
const db = new pg.Client();
await db.connect();
assert.equal((await db.query("select current_database() name")).rows[0].name, "creation_fixture");
const pin = "a".repeat(64);
const calls = [];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(predicate) {
  for (let i = 0; i < 100; i++) {
    if (await predicate()) return;
    await wait(50);
  }
  assert.fail("notification timeout");
}
async function start() {
  const client = new pg.Client({ user: "petwins_creation_delivery" });
  await client.connect();
  await assert.rejects(client.query("SELECT * FROM public.petwins_creation_sessions"), (e) => e.code === "42501");
  await listen(client, pin, async (msg) => {
    calls.push(msg);
    if (calls.length === 1)
      await db.query(
        "INSERT INTO public.petwins_creation_image_tasks VALUES('onboarding:new','failed','reference_asset_missing',now()); UPDATE public.petwins_creation_sessions SET status='failed' WHERE session_id='onboarding:new'",
      );
    return msg.ref || (calls.length === 1 ? "om_first" : "om_second");
  });
  return client;
}
let worker = await start();
await db.query(`BEGIN; INSERT INTO public.petwins_creation_sessions(session_id) VALUES('onboarding:rollback'); ROLLBACK;
 UPDATE public.petwins_creation_sessions SET status='completed' WHERE session_id='onboarding:old';
 INSERT INTO public.petwins_creation_sessions(session_id,phase) VALUES ('pet-sync:1',null),('onboarding:synced','account_pet_local_sync_completed'),('other',null);
 WITH t AS (INSERT INTO public.petwins_creation_sessions(session_id) VALUES('onboarding:test') RETURNING user_id)
 INSERT INTO public.petwins_analytics_user_flags SELECT user_id,true FROM t;`);
await wait(180);
assert.equal(calls.length, 0);
await db.query("INSERT INTO public.petwins_creation_sessions(session_id) VALUES('onboarding:new')");
await until(() => calls.length >= 2);
assert.deepEqual(
  calls.map((c) => [c.tone, c.ref]),
  [
    ["info", null],
    ["error", "om_first"],
  ],
);
await until(async () => !(await db.query("SELECT 1 FROM creation_push.pending")).rowCount);
assert.match(JSON.stringify(calls[1].view), /参考图缺失/);
await worker.end();
await db.query(
  "UPDATE public.petwins_creation_sessions SET status='completed',completed_at=now() WHERE session_id='onboarding:new'",
);
worker = await start();
await until(() => calls.length >= 3);
assert.equal(calls[2].tone, "success");
assert.equal(calls[2].ref, "om_first");
await until(async () => !(await db.query("SELECT 1 FROM creation_push.pending")).rowCount);
await db.query("UPDATE creation_push.queue SET rendered=null WHERE session_id='onboarding:new'");
await db.query(
  "UPDATE public.petwins_creation_sessions SET image_completed=4,image_total=8 WHERE session_id='onboarding:new'",
);
await until(() => calls.length === 4);
assert.match(JSON.stringify(calls.at(-1).view), /4\/8/);
const drag =
  "insert into public.petwins_app_analytics_events(device_id,event_type,received_at,user_id) values ('dev','desktop_pet.drag_released',now(),";
await db.query(drag + "gen_random_uuid())");
await wait(100);
assert.equal(calls.length, 4);
await db.query(drag + "null)");
await until(() => calls.length === 5);
assert.equal(calls.at(-1).ref, "om_first");
assert.match(JSON.stringify(calls.at(-1).view), /1 次/);
await db.query(drag + "null)");
await wait(150);
assert.equal(calls.length, 5);
await db.query("INSERT INTO public.petwins_creation_workflow_runs VALUES('other')");
await until(() => calls.length === 6);
assert.notEqual(calls[5].key, calls[0].key);
await until(async () => !(await db.query("SELECT 1 FROM creation_push.pending")).rowCount);
await worker.end();
await db.end();
console.log("PostgreSQL transaction, scope, LISTEN, in-flight change and restart verified");
