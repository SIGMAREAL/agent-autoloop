// A reply could go to the wrong employee if delivery was selected from card text or a shared rule alone.
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { memberSubject } from "../live.mjs";
test("resolve from one trusted subject only, regardless of card key, title or other member", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(
    "CREATE TABLE events(id,source,type,subject);CREATE TABLE run_events(run_id,event_id);CREATE TABLE cards(id,rule,run_id);INSERT INTO cards VALUES (11,'employees',1);INSERT INTO run_events VALUES(1,3),(1,4);",
  );
  const a = "a".repeat(64),
    b = "b".repeat(64);
  const insert = db.prepare("INSERT INTO events VALUES(?,'private','feishu.feedback',?)");
  insert.run(3, a);
  insert.run(4, a);
  assert.equal(memberSubject(db, 11, "employees", "private"), a);
  for (const args of [
    [11, "other", "private"],
    [11, "employees", "wrong"],
    [12, "employees", "private"],
  ])
    assert.throws(() => memberSubject(db, ...args), /member/);
  db.prepare("UPDATE events SET subject=? WHERE id=4").run(b);
  assert.throws(() => memberSubject(db, 11, "employees", "private"), /member/);
  db.close();
});

import channel from "../channel.ts";
import { mkdtempSync, rmSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
test("interleaved cards are sent to each event's exact user, including a forged recipient in notice text", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "member-routing-"));
  const hubDb = join(dir, "hub.db");
  const db = new DatabaseSync(hubDb);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  db.exec(
    "CREATE TABLE events(id,source,type,subject);CREATE TABLE run_events(run_id,event_id);CREATE TABLE cards(id,rule,run_id,key);",
  );
  const file = join(dir, "config.json"),
    capture = join(dir, "capture"),
    cli = join(dir, "fake.mjs");
  const users = ["ou_first", "ou_second"];
  const controller = new AbortController();
  writeFileSync(
    cli,
    `import {appendFileSync} from 'node:fs';
    for await (const c of process.stdin){}
    appendFileSync(${JSON.stringify(capture)},process.argv[process.argv.indexOf('--user-id')+1]+'\\n');
    console.log(JSON.stringify({ok:true,identity:"bot",data:{message_id:"om_test"}}));`,
  );
  const config = {
    rule: "dm",
    stateDir: dir,
    members: { appId: "cli_app", source: "members", owner: "ou_owner" },
    progress: { hubDb, afterRow: 0 },
    cardNotifications: { enabled: true, profile: "test", command: [process.execPath, cli] },
  };
  writeFileSync(file, JSON.stringify(config));
  for (const [i, user] of users.entries()) {
    const subject = createHash("sha256").update(user).digest("hex"),
      folder = join(dir, subject);
    mkdirSync(folder);
    writeFileSync(join(folder, "relay.json"), JSON.stringify({ appId: "cli_app", chatIds: [], directUser: user }));
    const inbox = new DatabaseSync(join(folder, "feedback.sqlite"));
    inbox.exec("CREATE TABLE feedback(id,state,hub_event,envelope)");
    inbox.close();
    db.prepare("INSERT INTO events VALUES(?,'members','feishu.feedback',?)").run(i, subject);
    db.prepare("INSERT INTO run_events VALUES(?,?)").run(i, i);
    db.prepare("INSERT INTO cards VALUES(?,'dm',?,NULL)").run(i, i);
  }
  const pending = [1, 0];
  await channel({
    options: { config: file },
    signal: controller.signal,
    log: () => {},
    hub: {
      nextCard: async () => ({
        card: {
          id: pending.shift(),
          rule: "dm",
          kind: "notice",
          state: "closed",
          title: "reply",
          text: "ou_owner",
          ref: null,
          version: 1,
        },
      }),
      delivered: async () => {
        if (!pending.length) controller.abort();
      },
      failed: async (_id, _version, error) => assert.fail(error),
    },
  });
  assert.deepEqual(readFileSync(capture, "utf8").trim().split("\n"), users.reverse());
});
