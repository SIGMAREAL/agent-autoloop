import { ratingSignals, currentRatings } from "./page-rating.mjs";
import { daily, snapshot, signalsFor, summary } from "./gepa.mjs";
import { collectPlans } from "./bug-review-benchmark.mjs";
import { observed, prune, conversation } from "./realtime.mjs";
import { authorized, eventScope } from "./review-source.mjs";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { hash, jobRight, policy, requireRight } from "../../../platforms/core/rbac.mjs";
import { output } from "../../../platforms/core/policy.mjs";
import { store, confirm, day, record, report, comparison, follow } from "./review.mjs";
import { ghRequest } from "./github.mjs";
process.umask(0o077);
function read(path) {
  const s = lstatSync(path);
  if (!s.isFile() || s.mode & 0o077 || s.uid !== process.getuid()) throw Error("private_review_required");
  return JSON.parse(readFileSync(path, "utf8"));
}
export function records(config, date) {
  const hub = new DatabaseSync(config.hub, { readOnly: true });
  const items = [];
  try {
    for (const file of config.inboxes) {
      const c = read(file);
      const rule = c.access;
      if (rule.file !== config.file || !["private", "ops", "team", "group", "bugs", "slack"].includes(rule.route))
        throw Error("unapproved_inbox");
      const route = policy(config.file).routes[rule.route];
      if (route.realm !== rule.realm || route.platform !== c.platform || rule.direct !== route.direct)
        throw Error("mismatch");
      const db = new DatabaseSync(join(c.stateDir, "feedback.sqlite"), { readOnly: true });
      try {
        const activity = db
          .prepare("pragma table_info(feedback_activity)")
          .all()
          .some((r) => r.name === "elapsed");
        for (const row of hub
          .prepare(
            `SELECT e.id,e.subject,e.received_at,r.state,r.finished_at FROM events e JOIN run_events re ON re.event_id=e.id JOIN runs r ON r.id=re.run_id WHERE e.source=? AND e.type=? AND r.rule=? AND e.received_at>=? AND e.received_at<? ORDER BY e.received_at`,
          )
          .all(
            rule.source,
            c.platform + ".feedback",
            c.rule,
            new Date(date + "T00:00:00+08:00").toISOString(),
            new Date(Date.parse(date + "T00:00:00+08:00") + 86400000).toISOString(),
          )) {
          if (row.subject !== (route.direct ? route.only : route.conversation)) continue;
          const entry = db.prepare("select id,envelope from feedback where hub_event=?").get(row.id);
          if (!entry) continue;
          const { source, message } = JSON.parse(entry.envelope);
          if (source.conversationId !== row.subject) continue;
          let binding;
          try {
            binding = eventScope(c, entry);
          } catch {
            continue;
          }
          if (!authorized(config, binding)) continue;
          const tools = activity
            ? db.prepare("select tool,result,elapsed from feedback_activity where id=?").all(entry.id)
            : [];
          items.push({
            id: entry.id,
            actor: binding.actor,
            elapsed: row.finished_at
              ? Date.parse(row.finished_at) - Date.parse(row.received_at)
              : Date.now() - Date.parse(row.received_at),
            failed: ["failed", "error", "dead"].includes(row.state),
            text: message.text || "",
            tools,
          });
        }
      } finally {
        db.close();
      }
    }
  } finally {
    hub.close();
  }
  return items;
}
async function assessment(path, cfg, db, date, cmd, auth) {
  const { file } = cfg;
  const run = cmd === "review" || cmd === "benchmark";
  const signals = run
    ? signalsFor(
        db,
        db
          .prepare(
            "SELECT ref FROM review_decisions d WHERE answer IS NOT NULL AND EXISTS (SELECT 1 FROM review_stream s WHERE s.ref=d.ref) AND at>=? AND at<? ORDER BY at DESC",
          )
          .all(Date.parse(date + "T00:00:00+08:00") - 28 * 86400000, Date.parse(date + "T00:00:00+08:00") + 86400000)
          .map(({ ref }) => conversation(db, ref))
          .filter((e) => e?.id && authorized(cfg, e)),
      )
    : [];
  const ratings = new Map();
  const stores = (config) =>
    new Set(
      config.inboxes
        .map(read)
        .filter((c) => c.access?.file === file && c.viewStore)
        .map((c) => c.viewStore),
    );
  if (run)
    for (const store of stores(cfg)) {
      const votes = ratingSignals(store, Date.parse(date + "T00:00:00+08:00") + 86400000);
      if (votes.length)
        ratings.set(
          store,
          votes.map((v) => v.ref),
        );
      signals.push(...votes);
    }
  const benchmark = collectPlans(cfg, read, date, db, cmd === "review", signals);
  const check = () => {
    const now = read(path);
    if (now.file !== file || now.db !== cfg.db || now.feed !== cfg.feed || now.codex !== cfg.codex)
      throw Error("review_revoked");
    auth();
    requireRight(file, policy(file).jobs.review.creator, "audit");
    if (ratings.size) {
      const allowed = stores(now);
      for (const [dir, refs] of ratings)
        if (!allowed.has(dir) || !currentRatings(dir, refs)) throw Error("review_revoked");
    }
    for (const s of signals) if (s.source && !authorized(now, s.source)) throw Error("review_revoked");
    for (const s of signals) if (s.revalidate && !s.revalidate(now)) throw Error("review_revoked");
  };
  const recordQuality =
    run && cfg.feed && cfg.codex ? await daily({ cfg, db, date, signals, authorize: check }) : snapshot(db, date);
  benchmark.quality = summary(recordQuality);
  return benchmark;
}
async function main() {
  const [path, cmd, kind, ref, scenario] = process.argv.slice(2);
  const cfg = read(path),
    { file } = cfg,
    p = policy(file);
  const date = day(Date.now() - 86400000);
  const auth = () => jobRight({ file, job: "review" }, "review", "review");
  auth();
  const db = store(cfg.db);
  try {
    if (cmd === "benchmark") {
      requireRight(file, p.operator, "audit");
      console.log(JSON.stringify(await assessment(path, cfg, db, date, cmd, auth)));
      return;
    }
    if (cmd === "quality") {
      requireRight(file, p.operator, "audit");
      console.log(JSON.stringify(snapshot(db, kind || date)));
      return;
    }
    if (cmd === "evidence" || cmd === "problem" || cmd === "preference" || cmd === "changed") {
      requireRight(file, p.operator, "audit");
      if (cmd === "evidence")
        console.log(JSON.stringify(db.prepare("select * from evidence order by day desc limit 100").all()));
      else if (cmd === "changed") db.prepare("UPDATE cases SET changed=? WHERE id=?").run(day(Date.now()), kind);
      else console.log(confirm(db, kind, ref, cmd, scenario));
      return;
    }
    if (!["review", "report", "preview"].includes(cmd)) throw Error("unknown_task");
    prune(db);
    const recent = cfg.feed ? observed(db, date).filter((e) => authorized(cfg, e)) : [];
    const merged = new Map(records(cfg, date).map((e) => [e.id, e]));
    for (const e of recent) {
      const old = merged.get(e.id);
      merged.set(
        e.id,
        old
          ? {
              ...old,
              ...e,
              failed: old.failed || e.failed,
              elapsed: Math.max(old.elapsed, e.elapsed),
              tools: e.tools.length ? e.tools : old.tools,
            }
          : e,
      );
    }
    const list = [...merged.values()];
    const stats = record(db, date, list);
    if (cmd === "review")
      await follow(db, (...args) => {
        auth();
        requireRight(file, p.jobs.review.creator, "issues");
        return ghRequest(...args);
      });
    const cases = db
      .prepare(
        "SELECT c.* FROM cases c LEFT JOIN review_sync s ON s.id=c.id WHERE coalesce(s.reason,'')='' OR EXISTS(SELECT 1 FROM review_hits h WHERE h.id=c.id)",
      )
      .all()
      .map((r) => ({ ...r, comparison: comparison(db, r.kind, r.changed) }));
    const benchmark = await assessment(path, cfg, db, date, cmd, auth);
    const view = report(date, stats, cases, list.length, benchmark);
    const print = {
      date,
      total: list.length,
      signals: Object.fromEntries(Object.entries(stats).map(([k, a]) => [k, a.length])),
      cases: cases.length,
      benchmark,
    };
    if (cmd !== "review") {
      jobRight({ file, job: "report" }, "report", "notify");
      const recipient = read(cfg.recipient);
      if (hash(recipient.directUser) !== p.operator.actor || p.jobs.report.creator.actor !== p.operator.actor)
        throw Error("owner_only");
      const dest = {
        ...recipient,
        platform: p.operator.platform,
        grants: ["send"],
        allowedConversations: [p.operator.actor],
        directChat: cfg.chat,
      };
      const adapter = await output(dest),
        send = adapter.privateNotices(dest, cfg.pin);
      await adapter.render(view);
      print.rendered = true;
      if (
        cmd === "report" &&
        db.prepare("UPDATE daily SET reported='pending' WHERE day=? AND reported IS NULL").run(date).changes
      ) {
        try {
          const id = await send({ view, tone: "info", key: hash("assistant-report-" + date).slice(0, 32) });
          db.prepare("UPDATE daily SET reported=? WHERE day=?").run(hash(id), date);
          print.delivered = true;
        } catch (err) {
          if (err.beforeSend) db.prepare("UPDATE daily SET reported=NULL WHERE day=?").run(date);
          throw err;
        }
      }
    }
    console.log(JSON.stringify(print));
  } finally {
    db.close();
  }
}
await main();
