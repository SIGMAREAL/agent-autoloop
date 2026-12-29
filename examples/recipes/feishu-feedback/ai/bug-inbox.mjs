import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { digest, isBug } from "./governance.mjs";
export function readInbox(c, after = 0) {
  const db = new DatabaseSync(join(c.stateDir, "feedback.sqlite"), { readOnly: true });
  try {
    const rows = db
      .prepare(
        "WITH decisions AS (SELECT id,issue,decision,reason,'' AS action FROM feedback WHERE NOT EXISTS (SELECT 1 FROM feedback_plans p WHERE p.feedback_id=feedback.id) UNION ALL SELECT feedback_id,issue,decision,reason,action_key FROM feedback_actions) SELECT f.id,f.hub_event,d.issue,d.decision,d.reason,d.action,json_extract(f.envelope,'$.source') AS src,(SELECT json_extract(w.draft,'$.title') FROM issue_write_attempts w WHERE w.feedback_id=f.id AND w.issue=d.issue LIMIT 1) AS title FROM decisions d JOIN feedback f ON f.id=d.id WHERE d.decision IN ('created','duplicate','needs_info')",
      )
      .all();
    return rows.flatMap((r) => {
      const source = JSON.parse(r.src);
      const at = Number(source.createdAt) || Date.parse(source.createdAt);
      if (!c.allowedConversations.includes(source.conversationId) || !(at > after)) return [];
      const flag = /^BUG:(report|repeat|followup|gap|query)\b/i.exec(r.reason);
      const kind = flag ? flag[1].toLowerCase() : r.decision === "created" ? "report" : "unconfirmed";
      return [
        {
          id: r.id,
          hub: r.hub_event,
          issue: r.issue,
          kind,
          at,
          source,
          decision: r.decision,
          bug: Boolean(flag) || isBug(r.title),
          key: digest([r.id, r.issue, r.action]),
        },
      ];
    });
  } finally {
    db.close();
  }
}
export function personFor(c, row) {
  const { messageId, conversationId } = row.source;
  if (
    /^form_[a-f0-9]{64}$/.test(messageId) &&
    /^[a-f0-9]{64}$/.test(row.source.formReporter) &&
    ["report", "repeat"].includes(row.kind)
  )
    return row.source.formReporter;
  if (!/^om_[\w-]+$/.test(messageId) || !["report", "repeat"].includes(row.kind)) return null;
  const app = c.cardNotifications;
  try {
    const j = JSON.parse(
      execFileSync(
        app.program,
        ["api", "GET", "/open-apis/im/v1/messages/" + messageId, "--as", "bot", "--profile", app.profile],
        { encoding: "utf8", timeout: 15000, stdio: ["ignore", "pipe", "ignore"] },
      ),
    );
    const m = j.data?.items?.[0];
    if (
      m?.message_id !== messageId ||
      m.sender?.sender_type !== "user" ||
      !m.sender.id ||
      createHash("sha256").update(m.chat_id).digest("hex") !== conversationId
    )
      return null;
    return digest([conversationId, m.sender.id]);
  } catch {
    return null;
  }
}
export function fixes(path, base, numbers) {
  const out = new Map();
  if (!numbers.length) return out;
  if (!numbers.every((n) => Number.isSafeInteger(n) && n > 0) || !/^[\w.-]+$/.test(base))
    throw Error("invalid_git_scope");
  const lines = execFileSync(
    "git",
    [
      "-C",
      path,
      "log",
      "origin/" + base,
      "--format=%H %s",
      "--extended-regexp",
      "--grep=#(" + numbers.join("|") + ")([^0-9]|$)",
    ],
    { encoding: "utf8", timeout: 30000 },
  );
  for (const line of lines.split("\n")) {
    if (!/^[a-f0-9]{40} fix(?:\(|:|!)/i.test(line)) continue;
    for (const [, n] of line.matchAll(/#(\d+)\b/g)) if (!out.has(+n)) out.set(+n, line.slice(0, 12));
  }
  return out;
}
