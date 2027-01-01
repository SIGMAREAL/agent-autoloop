import { deliveryStage, develop, enabled, enqueue, requestedCases } from "./bug-delivery.mjs";
import { investigate } from "./bug-repair.mjs";
import { signal, trackingRules, validMode } from "./bug-events.mjs";
import { jobFile } from "../../../platforms/core/rbac.mjs";
import { validId } from "../../../platforms/core/policy.mjs";
import { bindConfig } from "../../../platforms/core/policy.mjs";
import { createHash } from "node:crypto";
import { readFileSync, statSync, mkdirSync, realpathSync } from "node:fs";
import { join, isAbsolute, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { readInbox, personFor, fixes } from "./bug-inbox.mjs";
import { checkTarget, github } from "./bug-service.mjs";
import { answerQuestions, describe, loadIssues, linkedFix, finalNotices, queryCards } from "./bug-status.mjs";
import { systemic } from "./governance.mjs";
process.umask(0o077);
const [command, path, number, version, channel] = process.argv.slice(2);
if (!path || statSync(path).mode & 0o077) throw Error("private_config_required");
jobFile(path, "bugs", "bugs");
const c = bindConfig(JSON.parse(readFileSync(path, "utf8"))),
  g = c.bugGovernance;
if (
  !g ||
  !validMode(g) ||
  (g.live &&
    (!enabled(c) || !g.changeRule || [g.changeRule, g.trackingRule, g.queryRule, c.rule].includes(g.delivery.rule))) ||
  !g.eventSource ||
  !g.queryRule ||
  g.queryRule === c.rule ||
  !isAbsolute(g.historyFile) ||
  statSync(g.historyFile).mode & 0o077 ||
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
  c.cardNotifications.enabled !== true ||
  c.cardNotifications.command ||
  c.progress ||
  !g.trackingRule ||
  !isAbsolute(g.hubDb) ||
  !Array.isArray(c.cardNotifications.viewRules) ||
  c.cardNotifications.viewRules.length !== trackingRules(g).length + 1 ||
  new Set([g.queryRule, ...trackingRules(g)]).size !== c.cardNotifications.viewRules.length ||
  ![g.queryRule, ...trackingRules(g)].every((r) => c.cardNotifications.viewRules.includes(r)) ||
  !validId("app", g.tenantApp, c.eventType)
)
  throw Error("invalid_governance_binding");
const relay = JSON.parse(readFileSync(c.cardNotifications.relayConfig, "utf8"));
if (relay.directUser || relay.chatIds?.length !== 1 || relay.chatIds[0] !== g.target || relay.appId !== g.tenantApp)
  throw Error("invalid_card_destination");
async function submit(summary, notice) {
  if (!notice.length) return console.log(summary);
  if (notice.length > 10) throw Error("too_many_reply_cards");
  await checkTarget(c);
  console.log(summary + "\n\n```agent-autoloop\n" + JSON.stringify({ notice }) + "\n```");
}
if (command === "check") {
  await checkTarget(c);
  const count = readInbox(c, g.since).filter((e) => e.bug).length;
  console.log("专群与收件箱核对通过，新决策 " + count);
} else {
  mkdirSync(g.work, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(g.work, "queue.sqlite"));
  db.exec("PRAGMA busy_timeout=5000");
  db.exec("CREATE TABLE IF NOT EXISTS facts(k TEXT PRIMARY KEY,v TEXT NOT NULL)");
  const get = db.prepare("SELECT v FROM facts WHERE k=?");
  const set = db.prepare("INSERT OR REPLACE INTO facts VALUES(?,?)");
  const state = { get: (k) => JSON.parse(get.get(k)?.v ?? "null"), set: (k, v) => set.run(k, JSON.stringify(v)) };
  // The hub owns retries once a notice has been committed. Keep the old delivery receipts and silent baseline.
  const hub = new DatabaseSync(g.hubDb, { readOnly: true });
  const recorded = hub.prepare("SELECT 1 FROM cards WHERE rule=? AND fyi=1 AND substr(key,-65)=? LIMIT 1");
  const rules = command === "query" ? [g.queryRule] : trackingRules(g);
  const known = (key) => state.get(key) || rules.some((rule) => recorded.get(rule, ":" + key));
  try {
    async function snapshot() {
      const history = JSON.parse(readFileSync(g.historyFile, "utf8"));
      if (history.repo !== c.repo) throw Error("wrong_repository");
      const cases = new Map(history.cases.map((row) => [row.number, { ...row, historical: true }]));
      const events = readInbox(c, g.since).filter((e) => e.bug && e.issue);
      for (const e of events) {
        const k = "person:" + e.key;
        const person = state.get(k) || (await personFor(c, e));
        if (person && command === "tick") state.set(k, person);
        if (!cases.has(e.issue)) cases.set(e.issue, { number: e.issue, events: [] });
        const row = cases.get(e.issue);
        row.events.push({ kind: e.kind, at: e.at, key: e.key, person });
        if (e.decision === "created" && !row.historical) row.created = true;
      }
      const numbers = [...cases.keys()];
      const issues = await loadIssues(c.repo, numbers);
      const commits = fixes(g.source, g.base, numbers);
      return [...cases.values()].map((row) => {
        const issue = issues.get(row.number);
        const pr = linkedFix(issue, c.repo, g.base);
        const status = describe({
          ...row,
          issue,
          pr,
          commit: commits.get(row.number),
          ...state.get("release:" + row.number),
        });
        return {
          ...status,
          stage: deliveryStage(status, state.get("delivery:" + row.number)),
          historical: !!row.historical,
          created: !!row.created,
        };
      });
    }
    if (command === "develop" || command === "pilot") {
      if (!enabled(c) || !process.env.PETWINS_SCRATCH_DIR) throw Error("isolated_delivery_required");
      await checkTarget(c);
      let numbers;
      if (command === "pilot") {
        if (!g.delivery.include.includes(Number(number))) throw Error("explicit_case_required");
        numbers = [Number(number)];
      } else {
        const context = realpathSync(process.env.AGENT_AUTOLOOP_CONTEXT || "");
        if (!context.startsWith(realpathSync(c.contextRoot) + sep) || statSync(context).size > 1024 * 1024)
          throw Error("invalid_context");
        numbers = requestedCases(c, JSON.parse(readFileSync(context, "utf8")).events);
      }
      const api = github(c);
      const rows = await snapshot();
      const events = readInbox(c, g.since);
      for (const n of numbers) {
        const result = await develop({ c, state, api, events, rows, number: n, investigate });
        console.log("Bug", n, result.stage, result.pr || result.reason || "");
        if (result.stage === "draft" && command === "develop") await signal(c, ["draft", n, result.pr]);
      }
    } else if (command === "query") {
      const context = realpathSync(process.env.AGENT_AUTOLOOP_CONTEXT || "");
      if (!context.startsWith(realpathSync(c.contextRoot) + sep) || statSync(context).size > 1024 * 1024)
        throw Error("invalid_context");
      const { events } = JSON.parse(readFileSync(context, "utf8"));
      const inbox = new DatabaseSync(join(c.stateDir, "feedback.sqlite"), { readOnly: true });
      try {
        const row = inbox.prepare("SELECT envelope FROM feedback WHERE id=?");
        const cards = await answerQuestions({
          c,
          events,
          known,
          read: (id) => JSON.parse(row.get(id).envelope),
          snapshot,
        });
        await submit("专群 Bug 查询完成", cards);
      } finally {
        inbox.close();
      }
    } else if (["tick", "baseline", "preview"].includes(command)) {
      const rows = await snapshot();
      if (command === "preview") {
        console.log(JSON.stringify(queryCards(c.stateDir, c.repo, rows, { historical: true, all: true })));
      } else {
        const api = github(c);
        for (const p of rows) {
          if (!p.created || p.closed || state.get("assigned:" + p.number)) continue;
          if (command === "tick") await api.assign(p);
          else if (p.owner === "未指派") continue;
          state.set("assigned:" + p.number, true);
        }
        state.set("queue", rows);
        state.set("improvements", systemic(rows));
        if (command === "tick" && enabled(c)) await enqueue({ c, state, rows, events: readInbox(c, g.since) });
        const cards = finalNotices(c, rows, known);
        if (command === "baseline") for (const card of cards) state.set(card.key, true);
        await submit("已核对 " + rows.length + " 张 Bug。", command === "baseline" ? [] : cards.slice(0, 10));
      }
    } else if (command === "release" || command === "accept") {
      const p = state.get("queue")?.find((p) => p.number === Number(number));
      const key = "release:" + Number(number),
        prev = state.get(key);
      if (!p || !/^[0-9]+(?:\.\d+){1,3}(?:-[\w.-]+)?$/.test(version || "") || !/^[\w.-]{1,50}$/.test(channel || ""))
        throw Error("issue_version_channel_required");
      const release = version + " / " + channel;
      if (command === "accept" && prev?.release !== release) throw Error("confirmed_release_required");
      const at = prev?.release === release ? prev.at : Date.now();
      state.set(key, { release, accepted: command === "accept", at });
      if (g.changeRule) await signal(c, [command, p.number, release, at]);
    } else throw Error("invalid_command");
  } catch (e) {
    if (process.env.PETWINS_EVIDENCE_DIR && ["develop", "pilot"].includes(command)) {
      const { writeFileSync } = await import("node:fs");
      const detail = String(e.stderr || e.stdout || "");
      const tags =
        detail.match(
          /ENOTCACHED|authentication required|unsupported model|not supported|not logged in|No such file|Permission denied|failed to connect|error: unexpected argument|rate limit|401 Unauthorized|npm error code [A-Z0-9]+/gi,
        ) || [];
      writeFileSync(
        join(process.env.PETWINS_EVIDENCE_DIR, "repair-error.json"),
        JSON.stringify({
          stage: e.stage,
          reason: /^[a-z0-9_]+$/.test(e.message) ? e.message : e.code || e.name,
          status: e.status,
          signal: e.signal,
          tags: tags.slice(-4),
        }),
      );
    }
    console.error("Bug 任务未完成", e.errors?.map((x) => x.code || x.name) || e.code || e.name);
    process.exitCode = 1;
  } finally {
    hub.close();
    db.close();
  }
}
