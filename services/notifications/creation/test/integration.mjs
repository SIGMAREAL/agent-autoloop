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
    return msg.ref || (calls.length === 1 ? "om_first" : "om_" + msg.key);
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
assert.equal(calls[2].tone, "warning");
assert.match(JSON.stringify(calls[2].view), /云端曾报告失败/);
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
// A burst should result in just the latest progress, without delaying other sessions or terminal states.
await db.query(
  "INSERT INTO public.petwins_creation_sessions(session_id,device_id,image_completed,image_total) VALUES ('onboarding:burst','burst',0,11)",
);
await until(() => calls.length === 7);
const sentAt = performance.now();
const progress = (n) =>
  db.query("UPDATE public.petwins_creation_sessions SET image_completed=$1 WHERE session_id='onboarding:burst'", [n]);
await progress(1);
await wait(200);
await progress(4);
await wait(200);
assert.equal(calls.length, 7);
await db.query("UPDATE public.petwins_creation_sessions SET status='failed' WHERE session_id='other'");
await until(() => calls.length === 8);
assert.equal(calls.at(-1).tone, "error");
await wait(9500);
await until(() => calls.length === 9);
assert.ok(performance.now() - sentAt >= 9900);
assert.match(JSON.stringify(calls.at(-1).view), /4\/11/);
await progress(8);
await wait(100);
await db.query(
  "UPDATE public.petwins_creation_sessions SET status='completed',image_completed=11 WHERE session_id='onboarding:burst'",
);
await until(() => calls.length === 10);
assert.equal(calls.at(-1).tone, "success");
assert.match(JSON.stringify(calls.at(-1).view), /11\/11/);
await db.query(drag.replace("'dev'", "'burst'") + "null)");
await until(() => calls.length === 11);
assert.match(JSON.stringify(calls.at(-1).view), /1 次/);
await until(async () => !(await db.query("SELECT 1 FROM creation_push.pending")).rowCount);
// Publishing images and recording ownership happen in separate transactions in either order.
for (const first of ["local", "formal"]) {
  const id = "onboarding:late-" + first,
    start = calls.length;
  const {
    rows: [{ owner }],
  } = await db.query("INSERT INTO public.petwins_users(id) VALUES(gen_random_uuid()) RETURNING id AS owner");
  await db.query(
    "INSERT INTO public.petwins_pets(creator_user_id,owner_user_id,created_at) VALUES($1,$1,now()-interval '1 day'),(gen_random_uuid(),$1,now())",
    [owner],
  );
  await db.query("INSERT INTO public.petwins_creation_sessions(session_id,user_id,status) VALUES($1,$2,'completed')", [
    id,
    owner,
  ]);
  await until(() => calls.length === start + 1);
  const card = calls.at(-1);
  assert.match(JSON.stringify(card.view), /此前已创建 1 只/);
  const local = () =>
    db.query("UPDATE public.petwins_creation_sessions SET local_pet_id='same' WHERE session_id=$1", [id]);
  const formal = () =>
    db.query(
      "INSERT INTO public.petwins_pets(creator_user_id,owner_user_id,first_device_id,first_device_local_pet_id,created_at) VALUES($1,$1,'dev','same',now())",
      [owner],
    );
  for (const write of first === "local" ? [local, formal] : [formal, local]) await write();
  await until(() => calls.length === start + 2);
  assert.equal(calls.at(-1).ref, "om_" + card.key);
  assert.match(JSON.stringify(calls.at(-1).view), /第 2 只.*当前拥有 3 只.*当日新增 1 只/);
  await until(async () => !(await db.query("SELECT 1 FROM creation_push.pending")).rowCount);
}
// The process restart can arrive after ready. A second request can still say attempt=1.
const arrivalId = "onboarding:late-formal";
const ref = calls.at(-1).ref;
const event = async (req, phase, seconds) =>
  db.query(
    `
 INSERT INTO public.petwins_creation_events(session_id,user_id,device_id,event_type,metadata_json,created_at,status)
 SELECT session_id,user_id,device_id,'creation_completion_runtime_observed',
 jsonb_build_object('operationId','same','requestId',$2::text,'attempt',1,'runtimePreparation',jsonb_build_object('phase',$3::text)),
 created_at+make_interval(secs=>$4),'info' FROM public.petwins_creation_sessions WHERE session_id=$1`,
    [arrivalId, req, phase, seconds],
  );
const seen = (re) => calls.at(-1).ref === ref && re.test(JSON.stringify(calls.at(-1).view));
await event("first", "await_ack", 10);
await until(() => seen(/等待桌面确认/));
await event("first", "await_ack", 11);
await event("second", "ready", 60);
await until(() => seen(/第 1 次.*未收到结果.*第 2 次.*就绪/));
assert.ok(!seen(/重启/));
const processEvent = (kind, seconds, actor = "user_id") =>
  db.query(
    `
 INSERT INTO public.petwins_app_analytics_events(user_id,device_id,event_type,received_at,occurred_at_ms,app_session_id)
 SELECT ${actor},device_id,$2,created_at+interval '65 seconds',
 floor(extract(epoch from created_at)*1000)+$3::bigint*1000,$2 FROM public.petwins_creation_sessions WHERE session_id=$1`,
    [arrivalId, kind, seconds],
  );
await processEvent("app.process_ended", 30);
await processEvent("app.process_started", 40, "gen_random_uuid()");
await until(async () => !(await db.query("SELECT 1 FROM creation_push.pending")).rowCount);
assert.ok(!seen(/重启/));
await processEvent("app.process_started", 40);
await until(() => seen(/重启后就绪/));
assert.equal(calls.at(-1).tone, "warning");
assert.equal(calls.at(-1).ref, ref);
await worker.end();
await db.end();
console.log("PostgreSQL transaction, scope, LISTEN, in-flight change and restart verified");
