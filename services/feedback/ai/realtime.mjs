import { historyEvidence } from "./history-review.mjs";
import { reasons } from "./review-vocabulary.mjs";
// The collector never gives the model a write tool. Only a fixed, public-safe vocabulary can cross the boundary.
import { hash } from "../../../platforms/core/rbac.mjs";
import { clean } from "../../../platforms/core/review-feed.mjs";
import { day, confirm, checks, scenarios } from "./review.mjs";
export function accept(db, e) {
  if (
    !e.id ||
    !e.scope ||
    e.bot ||
    !Number.isSafeInteger(e.at) ||
    !["receive", "tool", "send", "run"].includes(e.event)
  )
    return;
  const ref = hash(e.id),
    key = hash(
      JSON.stringify([
        ref,
        e.event,
        e.event === "tool" ? [e.tool, e.at, e.call] : e.event === "send" ? [e.card, e.version, e.result] : null,
      ]),
    );
  db.prepare("INSERT OR IGNORE INTO review_stream(k,ref,scope,actor,at,event,data) VALUES (?,?,?,?,?,?,?)").run(
    key,
    ref,
    e.scope,
    e.actor || null,
    e.at,
    e.event,
    JSON.stringify(clean(e)),
  );
}
export function prune(db, now = Date.now()) {
  const cutoff = now - 30 * 86400000;
  for (const table of ["review_stream", "review_decisions", "review_hits"])
    db.prepare("DELETE FROM " + table + " WHERE at<?").run(cutoff);
}
export function conversation(db, ref, until = Number.MAX_SAFE_INTEGER) {
  const events = db
    .prepare("SELECT data FROM review_stream WHERE ref=? AND at<=? ORDER BY at,rowid")
    .all(ref, until)
    .map((r) => JSON.parse(r.data));
  const request = events.find((e) => e.event === "receive") || events[0];
  const tools = events.filter((e) => e.event === "tool" && e.result !== "legacy"),
    sent = events.filter((e) => e.event === "send"),
    end = events.at(-1);
  return {
    ...request,
    tools,
    sent,
    failed: request.platform === "wecom" ? sent.at(-1)?.result === "failed" : events.some((e) => e.result === "failed"),
    elapsed: Math.max(0, end.at + (end.elapsed || 0) - request.at),
    errors: events.filter((e) => e.error).map((e) => e.error),
  };
}
export function observed(db, date) {
  return db
    .prepare("SELECT ref FROM review_stream GROUP BY ref HAVING date(min(at)/1000,'unixepoch','+8 hours')=?")
    .all(date)
    .map(({ ref }) => conversation(db, ref));
}
export async function judge(db, evaluate, { limit = 50, ready = Infinity, authorized = () => true } = {}) {
  const queue = db
    .prepare(
      `SELECT ref,min(at) at,max(rowid) revision,min(rowid) first FROM review_stream GROUP BY ref
 HAVING max(rowid)>coalesce((SELECT revision FROM review_decisions d WHERE d.ref=review_stream.ref),0)
 AND coalesce((SELECT retry FROM review_decisions d WHERE d.ref=review_stream.ref),0)<=?
 AND (max(at)<=? OR min(at)<=? OR ?=1) ORDER BY at,first`,
    )
    .all(
      Date.now(),
      Number.isFinite(ready) ? ready - 3000 : 0,
      Number.isFinite(ready) ? ready - 90000 : 0,
      Number(!Number.isFinite(ready)),
    );
  let count = 0;
  for (const { ref, revision, at, first } of queue) {
    if (count >= limit) break;
    const current = conversation(db, ref);
    if (!authorized(current)) continue;
    if (
      Number.isFinite(ready) &&
      current.sent.at(-1)?.result !== "ok" &&
      ready - at < (current.platform === "wecom" ? 600000 : 90000)
    )
      continue;
    const previous = !current.actor
      ? []
      : db
          .prepare(
            "SELECT ref FROM review_stream WHERE scope=? AND actor=? AND at>=? AND (at<? OR (at=? AND rowid<?)) AND ref<>? GROUP BY ref ORDER BY min(at) DESC,min(rowid) DESC LIMIT 4",
          )
          .all(current.scope, current.actor, at - 86400000, at, at, first, ref)
          .reverse()
          .map((v) => conversation(db, v.ref, at))
          .filter(authorized);
    const lock = db
      .prepare(
        `INSERT INTO review_decisions(ref,revision,at,retry) VALUES(?,0,?,?) ON CONFLICT(ref) DO UPDATE SET retry=excluded.retry WHERE retry<=? AND revision<?`,
      )
      .run(ref, at, Date.now() + 240000, Date.now(), revision);
    if (!lock.changes) continue;
    try {
      const answer =
        current.platform === "wecom" && !current.failed
          ? { verdict: "normal" }
          : { ...(await evaluate({ current, previous })) };
      if (db.prepare("SELECT max(rowid) n FROM review_stream WHERE ref=?").get(ref).n !== revision) {
        db.prepare("UPDATE review_decisions SET retry=0 WHERE ref=?").run(ref);
        continue;
      }
      if (!authorized(current)) throw Error("review_revoked");
      if (!["confirmed", "correct_refusal", "uncertain", "normal", "preference"].includes(answer.verdict))
        throw Error("invalid_review");
      const { scenario, reason } = answer;
      const kind =
        {
          timeout: "slow",
          false_refusal: "capability",
          contradiction: "inconsistent",
          delivery: "failed",
          tool_failure: "failed",
          repeated: "repeat",
          unclear: "unclear",
          omitted_result: "correction",
          inaccurate: "correction",
          permission: "capability",
          wrong_scope: "correction",
        }[reason] || answer.kind;
      const denied = current.tools.some((t) => t.result === "denied");
      const unverified =
        (reason === "omitted_result" &&
          (scenario !== "statistics" ||
            !historyEvidence(current.tools) ||
            !current.sent.some((s) => s.result === "ok" && s.text?.trim()))) ||
        (reason === "timeout" && current.elapsed <= 60000 && !current.failed) ||
        (reason === "tool_failure" &&
          !current.tools.some(
            (t, i) =>
              t.result === "failed" && !current.tools.slice(i + 1).some((x) => x.tool === t.tool && x.result === "ok"),
          )) ||
        (reason === "delivery" && current.sent.at(-1)?.result !== "failed") ||
        (reason === "false_refusal" && (denied || current.historical)) ||
        (reason === "permission" && (denied || current.historical));
      if (answer.verdict === "confirmed" && unverified) answer.verdict = "uncertain";
      const problem = answer.verdict === "confirmed";
      if (
        problem &&
        (!Object.hasOwn(checks, kind) ||
          !Object.hasOwn(scenarios, scenario) ||
          !Object.hasOwn(reasons, reason) ||
          !answer.evidence?.trim())
      )
        throw Error("invalid_classification");
      db.exec("BEGIN IMMEDIATE");
      try {
        if (!problem) {
          db.prepare("DELETE FROM review_hits WHERE ref=?").run(ref);
        }
        if (problem && !db.prepare("SELECT 1 FROM review_hits WHERE ref=?").get(ref)) {
          db.prepare("INSERT OR IGNORE INTO evidence VALUES(?,?,?,?)").run(day(at), kind, ref, current.elapsed);
          const id = confirm(db, kind, ref, "problem", scenario, reason);
          if (
            Number.isSafeInteger(answer.existing) &&
            answer.existing > 0 &&
            db.prepare("SELECT state FROM cases WHERE id=?").get(id).state === "new"
          )
            db.prepare("INSERT OR IGNORE INTO review_related(id,issue) VALUES(?,?)").run(id, answer.existing);
          db.prepare("INSERT OR IGNORE INTO review_hits VALUES(?,?,?,?,?,?)").run(
            id,
            ref,
            current.actor || null,
            at,
            current.elapsed,
            current.platform,
          );
        }
        db.prepare("UPDATE review_decisions SET revision=?,answer=?,retry=0 WHERE ref=?").run(
          revision,
          JSON.stringify(clean(answer)),
          ref,
        );
        db.exec("COMMIT");
        count++;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    } catch {
      db.prepare("UPDATE review_decisions SET retry=? WHERE ref=?").run(Date.now() + 60000, ref);
      console.error("review_analysis_deferred");
    }
  }
  return count;
}
