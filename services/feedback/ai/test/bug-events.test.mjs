// Only committed feedback and changes to tracked issues, PRs and checks may start governance.
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { watchDecisions, relevant, signal, trackingRules } from "../bug-events.mjs";
const c = {
  sourceToken: "test",
  hubUrl: "http://127.0.0.1:3350",
  repo: "example/app",
  bugGovernance: { trackingRule: "daily", changeRule: "changes", mode: "tracking", live: false },
};
test("scope changes by issue, linked PR or exact head, never by unrelated repo activity", () => {
  const rows = [{ number: 4, pr: { number: 5, headRefOid: "b".repeat(40) } }, { number: 7 }];
  for (const b of [{ pr: 5 }, { issues: [2, 7] }, { sha: "b".repeat(40) }]) assert.ok(relevant(b, rows));
  for (const b of [{ pr: 4 }, { issues: [5] }, { sha: "c".repeat(40) }, {}]) assert.ok(!relevant(b, rows));
  assert.deepEqual(trackingRules(c.bugGovernance), ["daily", "changes"]);
  assert.deepEqual(trackingRules({ trackingRule: "daily" }), ["daily"]);
});
test("committed Bug decisions are retried until routed, including split reports but excluding drafts and queries", async () => {
  const db = new DatabaseSync(":memory:");
  db.exec(
    "CREATE TABLE feedback(id,decision,issue,reason); CREATE TABLE feedback_actions(feedback_id,action_key,decision,issue,reason);CREATE TABLE feedback_plans(feedback_id); INSERT INTO feedback VALUES('a',NULL,NULL,NULL),('b',NULL,NULL,NULL),('c',NULL,NULL,NULL); INSERT INTO feedback_plans VALUES('c'); INSERT INTO feedback_actions VALUES('c','one',NULL,NULL,NULL);",
  );
  const sent = [];
  let ok = false;
  const drain = watchDecisions(db, c, async (config, key) => {
    sent.push(key);
    if (!ok) throw Error("offline");
  });
  db.exec(
    "BEGIN;UPDATE feedback SET decision='created',issue=2 WHERE id='a';ROLLBACK; UPDATE feedback SET decision='draft' WHERE id='b';UPDATE feedback SET decision='created',issue=1 WHERE id='c';",
  );
  await drain();
  assert.equal(sent.length, 0);
  db.exec(
    "UPDATE feedback SET decision='created',issue=4 WHERE id='a';UPDATE feedback_actions SET decision='duplicate',issue=4,reason='BUG:repeat' WHERE feedback_id='c';",
  );
  await assert.rejects(drain(), /offline/);
  ok = true;
  await drain();
  await drain();
  await drain();
  assert.equal(sent.length, 3);
  assert.deepEqual(sent[0], sent[1]);
  assert.notDeepEqual(sent[0], sent[2]);
  db.close();
});
test("an unbound or missing receipt is never acknowledged; retries reuse the key", async () => {
  const sent = [];
  const send = async (url, req) => {
    sent.push(JSON.parse(req.body));
    return Response.json({ event: 8, routed: sent.length === 1 ? [] : ["changes"] });
  };
  await assert.rejects(signal(c, ["feedback", "private"], send));
  assert.equal(await signal(c, ["feedback", "private"], send), 8);
  assert.equal(sent[0].id, sent[1].id);
  assert.ok(!JSON.stringify(sent).includes("private"));
});

test(
  "a committed WAL write by a different process wakes the local queue without a scheduled job",
  { timeout: 5000 },
  async (t) => {
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { listenDecisions } = await import("../bug-events.mjs");
    const dir = mkdtempSync(join(tmpdir(), "bug-activity-"));
    const path = join(dir, "feedback.sqlite");
    const db = new DatabaseSync(path);
    db.exec(
      "PRAGMA journal_mode=WAL; CREATE TABLE feedback(id,decision,issue,reason); CREATE TABLE feedback_actions(feedback_id,action_key,decision,issue,reason);CREATE TABLE feedback_plans(feedback_id); INSERT INTO feedback VALUES('f',NULL,NULL,NULL)",
    );
    let stop;
    t.after(async () => {
      await stop?.();
      db.close();
      rmSync(dir, { recursive: true, force: true });
    });
    const { promise, resolve } = Promise.withResolvers();
    stop = listenDecisions({ dir, db }, c, async (_, key) => resolve(key));
    await new Promise((r) => setTimeout(r, 100));
    const other = new DatabaseSync(path);
    other.exec("UPDATE feedback SET decision='created',issue=5 WHERE id='f'");
    other.close();
    assert.deepEqual(await promise, ["feedback", "f", "", 5]);
  },
);
test("completed proposal notifications survive a disconnected hub without retriggering the model", async () => {
  const { queueProgress } = await import("../bug-events.mjs");
  const db = new DatabaseSync(":memory:");
  db.exec(
    "CREATE TABLE feedback(id,decision,issue,reason);CREATE TABLE feedback_actions(feedback_id,action_key,decision,issue,reason);CREATE TABLE feedback_plans(feedback_id)",
  );
  const sent = [];
  let offline = true;
  const drain = watchDecisions(db, c, async (_, key) => {
    sent.push(key);
    if (offline) throw Error("offline");
  });
  const work = { stage: "proposed", plan: "new", attempts: 2 };
  await queueProgress(db, c.repo, 550, work);
  await assert.rejects(drain(), /offline/);
  await queueProgress(db, c.repo, 550, work);
  offline = false;
  assert.equal(await drain(), true);
  assert.deepEqual(sent[0], sent[1]);
  assert.equal(await drain(), undefined);
  await queueProgress(db, "org/other", 550, work);
  assert.equal(await drain(), true);
  assert.notDeepEqual(sent[0], sent[2]);
  db.close();
});
