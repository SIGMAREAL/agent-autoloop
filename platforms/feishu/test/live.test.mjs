// Guard against cross-chat reply routing and an in-flight stage overwriting the final answer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { LiveReplies, destination } from "../live.mjs";
import { renderReply } from "../channel.ts";

test("direct and group destinations cannot be mixed", () => {
  assert.deepEqual(destination({ directUser: "ou_owner", chatIds: [] }), ["--user-id", "ou_owner"]);
  assert.throws(() => destination({ directUser: "ou_owner", chatIds: ["oc_g"] }));
  assert.throws(() => destination({ chatIds: ["oc_g", "oc_h"] }));
});

test("stages follow the actual run, survive restart and never overwrite a final card", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "live-reply-"));
  const path = join(dir, "feedback.sqlite");
  const db = new DatabaseSync(path);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  db.exec(
    "CREATE TABLE feedback(id TEXT,state TEXT,hub_event INT,decision TEXT,issue INT,searched INT,envelope TEXT);CREATE TABLE run_events(run_id INT,event_id INT);CREATE TABLE runs(id INT,rule TEXT,state TEXT,attempts INT);CREATE TABLE cards(id INT,rule TEXT,key TEXT,run_id INT);",
  );
  const id = "a".repeat(64),
    subject = "b".repeat(64);
  const insert = db.prepare("INSERT INTO feedback VALUES(?,'dispatched',21,NULL,NULL,0,?)");
  insert.run("old", "{}");
  insert.run(id, JSON.stringify({ source: { conversationId: subject } }));
  db.exec("INSERT INTO run_events VALUES(6,21);INSERT INTO runs VALUES(6,'private','queued',0);");
  const config = {
    stateDir: dir,
    rule: "private",
    allowedConversations: [subject],
    progress: { hubDb: path, afterRow: 1 },
  };
  let live = new LiveReplies(config);
  const sent = [];
  const send = async (payload, ref) => {
    sent.push([JSON.stringify(payload), ref]);
    return "om_placeholder";
  };
  await live.tick(send);
  assert.equal(sent.length, 1);
  assert.match(sent[0][0], /排队/);
  db.exec("UPDATE runs SET state='claimed'");
  await live.tick(send);
  assert.equal(sent[1][1], "om_placeholder");
  assert.match(sent[1][0], /Codex/);
  db.exec(
    "CREATE TABLE feedback_activity(id TEXT PRIMARY KEY, tool TEXT);INSERT INTO feedback_activity VALUES('" +
      id +
      "','search_assets')",
  );
  await live.tick(send);
  assert.match(sent[2][0], /素材库/);

  live.close();
  live = new LiveReplies(config);
  db.exec(
    "INSERT INTO cards VALUES(1,'group','thread:group::" +
      id +
      "',6);INSERT INTO cards VALUES(2,'private','thread:private::" +
      id +
      "',6);UPDATE runs SET state='done'",
  );
  db.exec("DELETE FROM feedback WHERE id='old'");
  const file = join(dir, "access.json"),
    realm = "c".repeat(64);
  const configAccess = { platform: "feishu", access: { file, realm, route: "dm", direct: true } };
  const route = { platform: "feishu", realm, direct: true, allow: ["pages"] };
  const update = (disabled) =>
    writeFileSync(file, JSON.stringify({ owner: [realm + ":" + subject], routes: { dm: { ...route, disabled } } }), {
      mode: 0o600,
    });
  update([]);
  assert.equal(live.canLink(1, configAccess), false);
  assert.equal(live.canLink(2, configAccess), true);
  update(["pages"]);
  assert.equal(live.canLink(2, configAccess), false);
  assert.equal(live.claim(1), null);
  assert.equal(live.claim(2), "om_placeholder");
  assert.equal(live.claim(2), "om_placeholder");
  await live.tick(send);
  assert.equal(sent.length, 3);
  live.close();
});
test("headings, emphasis, list and data remain legible without enabling arbitrary markup", async () => {
  const card = await renderReply(
    {
      rule: "r",
      kind: "notice",
      state: "closed",
      title: "用户",
      text: "## 今日\n**8 人**有拖拽\n- 正常\n<at id=all>所有人</at>\n\n| 项目 | 人数 |\n|---|---:|\n| 活跃 | 8 |",
    },
    "r",
  );
  const els = card.body.elements;
  assert.equal(els.at(-1).tag, "table");
  assert.ok(els.some((e) => e.tag === "markdown" && e.content.includes("**8 人**")));
  assert.ok(els.every((e) => e.tag !== "markdown" || !e.content.includes("<at")));
  assert.ok(!JSON.stringify(els).includes("## 今日"));
});

test("a failed progress patch cannot starve local pings or the next request; only failed cards retry", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ping-"));
  const path = join(dir, "feedback.sqlite");
  const db = new DatabaseSync(path);
  db.exec("CREATE TABLE feedback(id TEXT,state TEXT,hub_event INT,decision TEXT,issue INT,searched INT,envelope TEXT)");
  const subject = "a".repeat(64);
  for (const state of ["pending", "local_ping", "pending"])
    db.prepare("INSERT INTO feedback VALUES(?,?,NULL,NULL,NULL,0,?)").run(
      String(db.prepare("select count(*) n from feedback").get().n),
      state,
      JSON.stringify({ source: { conversationId: subject } }),
    );
  const live = new LiveReplies({
    stateDir: dir,
    rule: "r",
    allowedConversations: [subject],
    progress: { hubDb: path, afterRow: 0 },
  });
  t.after(() => {
    live.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const sent = [];
  const send = async (payload, ref, key) => {
    if (key === "live-0" && !sent.length) throw Error("timeout");
    sent.push([key, JSON.stringify(payload)]);
    return "om_ok";
  };
  await assert.rejects(live.tick(send));
  assert.deepEqual(
    sent.map((s) => s[0]),
    ["live-1", "live-2"],
  );
  assert.match(sent[0][1], /在线/);
  await live.tick(send);
  assert.deepEqual(
    sent.map((s) => s[0]),
    ["live-1", "live-2", "live-0"],
  );
});
