import { watch } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { digest } from "./governance.mjs";

export function trackingRules(g) {
  return g.changeRule ? [g.trackingRule, g.changeRule] : [g.trackingRule];
}

export function signal(c, key, send = fetch) {
  return emit(c, key, send, c.bugGovernance?.changeRule, "bug.changed");
}
export function dispatchDevelopment(c, n, attempt = 0, stage = "new", send = fetch) {
  return emit(c, ["develop", n, attempt, stage], send, c.bugGovernance.delivery.rule, "bug.develop", n);
}
// A long-running model turn may outlive the first HTTP connection. The existing decision
// outbox drains these wakeups on its own connection and replays the same key after a lost ACK.
export async function queueProgress(db, repo, number, work) {
  const key = digest([repo, number, work.stage, work.attempts, work.pr, work.plan]);
  db.prepare("INSERT OR IGNORE INTO bug_pending(feedback,action,issue) VALUES(?,?,?)").run("work", key, number);
  await globalThis.autoloopPersist?.();
}
export function validMode(g) {
  return (
    (g?.mode === "tracking" && g.live === false) ||
    (g?.mode === "review" &&
      g.delivery?.reviewer === "owner" &&
      g.live === true &&
      !g.confirmation &&
      !!g.delivery?.rule)
  );
}
async function emit(c, key, send, rule, type, number) {
  const g = c.bugGovernance;
  if (!rule || !validMode(g) || !c.sourceToken || !/^http:\/\/127\.0\.0\.1:\d+\/?$/.test(c.hubUrl))
    throw Error("invalid_bug_target");
  const response = await send(new URL("/v1/events", c.hubUrl), {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(10000),
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + c.sourceToken },
    body: JSON.stringify({
      id: "bug:" + digest([c.repo, key]),
      type,
      detail: number ? JSON.stringify({ number }) : undefined,
      subject: "bugs:" + c.repo + (number ? "#" + number : ""),
      summary: number ? "排查和验证 Bug #" + number : "核对已跟踪的 Bug 变化",
    }),
  });
  if (!response.ok) throw Error("bug_dispatch_failed");
  const ack = await response.json();
  if (!Number.isSafeInteger(ack.event) || ack.event <= 0 || !Array.isArray(ack.routed) || !ack.routed.includes(rule))
    throw Error("bug_not_routed");
  await globalThis.autoloopPersist?.();
  return ack.event;
}

// A decision may be committed by another process. Queue its key in that same SQLite transaction.
export function watchDecisions(db, c, submit = signal) {
  if (!c.bugGovernance?.changeRule) return;
  db.exec(
    "CREATE TABLE IF NOT EXISTS bug_pending(feedback TEXT,action TEXT,issue INTEGER,PRIMARY KEY(feedback,action,issue))",
  );
  for (const table of ["feedback", "feedback_actions"]) {
    const split = table === "feedback_actions";
    if (c.bugGovernance.notifySince)
      db.exec(`CREATE TRIGGER IF NOT EXISTS bug_gap_${table} AFTER UPDATE OF decision ON ${table}
    WHEN OLD.decision IS NULL AND NEW.decision='needs_info' AND NEW.reason LIKE 'BUG:%'
    ${split ? "" : "AND NOT EXISTS(SELECT 1 FROM feedback_plans WHERE feedback_id=NEW.id)"}
    BEGIN INSERT OR IGNORE INTO bug_pending VALUES(${split ? "NEW.feedback_id,NEW.action_key" : "NEW.id,''"},0);END;`);
    db.exec(`CREATE TRIGGER IF NOT EXISTS bug_change_${table} AFTER UPDATE OF decision ON ${table}
     WHEN OLD.decision IS NULL AND NEW.issue>0 AND (NEW.decision='created' OR
       (NEW.decision='duplicate' AND NEW.reason LIKE 'BUG:%'))
       ${split ? "" : "AND NOT EXISTS(SELECT 1 FROM feedback_plans WHERE feedback_id=NEW.id)"}
     BEGIN INSERT OR IGNORE INTO bug_pending VALUES(${split ? "NEW.feedback_id,NEW.action_key" : "NEW.id,''"},NEW.issue); END;`);
  }
  const next = db.prepare("SELECT rowid,* FROM bug_pending ORDER BY rowid LIMIT 1");
  const ack = db.prepare("DELETE FROM bug_pending WHERE rowid=?");
  return async () => {
    const row = next.get();
    if (!row) return;
    await submit(c, ["feedback", row.feedback, row.action, row.issue]);
    ack.run(row.rowid);
    return true;
  };
}

export function relevant(bug, rows, repo, primary = repo) {
  return rows.some(
    ({ number, pr, repo: scope = primary }) =>
      (!repo || repo === scope) &&
      (bug.issues?.includes(number) || (bug.pr && pr?.number === bug.pr) || (bug.sha && pr?.headRefOid === bug.sha)),
  );
}

export async function forwardChange(c, item) {
  const entry = c.bugGovernance?.repositories?.[item.repo];
  if (
    !c.bugGovernance?.changeRule ||
    (c.bugGovernance.repositories
      ? entry?.id !== item.repositoryId || entry?.owner !== item.owner
      : c.repo !== item.repo)
  )
    throw Error("bug_repository_mismatch");
  const db = new DatabaseSync(join(c.bugGovernance.work, "queue.sqlite"), { readOnly: true });
  let rows;
  try {
    rows = JSON.parse(db.prepare("SELECT v FROM facts WHERE k='queue'").get().v);
  } finally {
    db.close();
  }
  if (!relevant(item.bug, rows, item.repo, c.repo)) return;
  return signal(c, ["github", item.repositoryId, item.id]);
}

// Watch the directory, since SQLite replaces WAL files. Drain on startup to recover across handover.
export function listenDecisions(inbox, c, submit) {
  const drain = watchDecisions(inbox.db, c, submit);
  if (!drain) return;
  let active,
    timer,
    dirty = false,
    closed = false;
  function wake() {
    dirty = true;
    if (active || timer || closed) return;
    active = (async () => {
      while (dirty && !closed) {
        dirty = false;
        if (await drain()) dirty = true;
      }
    })()
      .catch(() => {
        console.error("bug_change_pending_retry");
        if (!closed)
          timer = setTimeout(() => {
            timer = undefined;
            wake();
          }, 30000);
      })
      .finally(() => {
        active = undefined;
        if (dirty) wake();
      });
  }
  const watcher = watch(inbox.dir, (_, file) => {
    if (!file || file === "feedback.sqlite" || file === "feedback.sqlite-wal") wake();
  });
  wake();
  return async () => {
    closed = true;
    watcher.close();
    clearTimeout(timer);
    await active;
  };
}
