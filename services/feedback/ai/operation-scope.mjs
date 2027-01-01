// A shared URL locates a plan. Neither a URL nor a model's text grants permission.
import { DatabaseSync } from "node:sqlite";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { hash, requireRight } from "../../../platforms/core/rbac.mjs";

export function attachment(remote) {
  return { grant: hash(remote.family), thread: hash(JSON.stringify([remote.family, remote.thread || null])) };
}
export function checkGrant(c, actor, plan) {
  if (!plan.grant) return;
  if (!c.mcpGrantFile || actor.route !== plan.route || actor.realm !== plan.realm || plan.scope !== "dm:" + actor.actor)
    throw Error("access_denied");
  requireRight(c.access.file, actor, "chat");
  const db = new DatabaseSync(c.mcpGrantFile, { readOnly: true });
  try {
    const rows = db
      .prepare(
        "SELECT json_extract(data,'$.family') family FROM credentials WHERE kind IN ('access','refresh') AND expires>unixepoch() AND json_extract(data,'$.subject')=?",
      )
      .all(actor.realm + ":" + actor.actor);
    if (!rows.some((row) => typeof row.family === "string" && hash(row.family) === plan.grant))
      throw Error("access_denied");
  } finally {
    db.close();
  }
}
export function pass(dir, id, op, value) {
  const db = new DatabaseSync(join(dir, "controls.sqlite"));
  try {
    db.exec(
      "PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS browser_pass(key TEXT PRIMARY KEY, id TEXT,kind TEXT,expires INT);DELETE FROM browser_pass WHERE expires<=unixepoch()",
    );
    if (op !== "launch") {
      const consume = op === "exchange" || op === "logout";
      if (
        typeof value !== "string" ||
        !/^[a-f0-9]{64}$/.test(value) ||
        !db
          .prepare(
            (consume ? "DELETE FROM" : "SELECT * FROM") +
              " browser_pass WHERE id=? AND key=? AND kind=? AND expires>unixepoch()" +
              (consume ? " RETURNING *" : ""),
          )
          .get(id, hash(value), op === "exchange" ? "launch" : "session")
      )
        throw Error("access_denied");
      if (op !== "exchange") return;
    }
    const k = randomBytes(32).toString("hex");
    db.prepare("INSERT INTO browser_pass VALUES(?,?,?,unixepoch()+?)").run(
      hash(k),
      id,
      op === "launch" ? "launch" : "session",
      op === "launch" ? 90 : 1800,
    );
    return k;
  } finally {
    db.close();
  }
}
