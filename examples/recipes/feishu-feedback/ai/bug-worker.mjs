import { createHash } from "node:crypto";
import { readFileSync, statSync, mkdirSync } from "node:fs";
import { join, isAbsolute } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { readInbox, personFor, fixes } from "./bug-inbox.mjs";
import { transport, github } from "./bug-service.mjs";
import { cycle } from "./bug-cycle.mjs";
import { investigate } from "./bug-repair.mjs";
import { digest } from "./governance.mjs";
process.umask(0o077);
const [command, path, number, version, channel] = process.argv.slice(2);
if (!path || statSync(path).mode & 0o077) throw Error("private_config_required");
const c = JSON.parse(readFileSync(path, "utf8")),
  g = c.bugGovernance;
if (
  !g ||
  !Number.isSafeInteger(g.since) ||
  g.since < 1 ||
  !isAbsolute(g.source) ||
  !isAbsolute(g.work) ||
  c.allowedConversations.length !== 1 ||
  c.allowedConversations[0] !== createHash("sha256").update(g.target).digest("hex") ||
  !/^[\w.-]+\/[\w.-]+$/.test(c.repo) ||
  !/^[\w.-]+$/.test(g.base) ||
  !/^[\w-]+$/.test(g.owner) ||
  c.cardNotifications.profile !== g.profile ||
  c.cardNotifications.enabled !== false ||
  !/^cli_\w+$/.test(g.tenantApp)
)
  throw Error("invalid_governance_binding");
const out = transport(c);
if (command === "check") {
  out.check();
  const count = readInbox(c, g.since).filter((e) => e.bug).length;
  console.log("专群与收件箱核对通过，新决策 " + count);
} else {
  mkdirSync(g.work, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(g.work, "queue.sqlite"));
  db.exec("CREATE TABLE IF NOT EXISTS facts(k TEXT PRIMARY KEY,v TEXT NOT NULL)");
  const get = db.prepare("SELECT v FROM facts WHERE k=?");
  const set = db.prepare("INSERT OR REPLACE INTO facts VALUES(?,?)");
  const state = { get: (k) => JSON.parse(get.get(k)?.v ?? "null"), set: (k, v) => set.run(k, JSON.stringify(v)) };
  try {
    if (command === "tick") {
      const events = readInbox(c, g.since).filter((r) => r.bug);
      for (const e of events) {
        const k = "person:" + e.key;
        e.person = state.get(k) || personFor(c, e);
        if (e.person) state.set(k, e.person);
      }
      const numbers = [...new Set(events.map((e) => e.issue).filter(Boolean))];
      const commits = fixes(g.source, g.base, numbers);
      const result = await cycle({
        c,
        state,
        events,
        commits,
        api: github(c),
        send: out.send,
        investigate,
        now: Date.now(),
      });
      console.log("已核对 " + result.tracked + " 张 Bug，执行 " + result.investigated + " 项排查或修复。");
    } else if (command === "release" || command === "accept") {
      const p = state.get("queue")?.find((p) => p.number === Number(number));
      const key = "release:" + Number(number),
        prev = state.get(key);
      if (!p || !/^[0-9]+(?:\.\d+){1,3}(?:-[\w.-]+)?$/.test(version || "") || !/^[\w.-]{1,50}$/.test(channel || ""))
        throw Error("issue_version_channel_required");
      const release = version + " / " + channel;
      if (command === "accept" && prev?.release !== release) throw Error("confirmed_release_required");
      state.set(key, { release, accepted: command === "accept", at: prev?.release === release ? prev.at : Date.now() });
    } else if (command === "summary") {
      const message =
        "Bug 治理已接入。这里是唯一的飞书通知群。新 Bug 会自动分诊、排期并在验证通过后提出修复 PR，合并和发布需要人工确认。";
      const key = digest([g.since, message]);
      if (!state.get(key)) state.set(key, out.send(message, key));
      console.log("专群已确认接收");
    } else throw Error("invalid_command");
  } catch (e) {
    console.error("Bug 任务未完成", e.errors?.map((x) => x.code || x.name) || e.code || e.name);
    process.exitCode = 1;
  } finally {
    db.close();
  }
}
