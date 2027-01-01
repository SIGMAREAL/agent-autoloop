import { snapshot } from "./authorization.mjs";
import { source } from "../../../platforms/core/policy.mjs";
// Resolve transport ids only against an admitted inbox and its hub rule, never a supplied actor or directory.
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { readFileSync, readdirSync, lstatSync, unlinkSync } from "node:fs";
import { policy, principal, decide, hash, jobRight, requireRight } from "../../../platforms/core/rbac.mjs";
import { loadView } from "../../../packages/a2ui/artifacts.mjs";
import { accept, prune } from "./realtime.mjs";
const readOnly = (file) => new DatabaseSync(file, { readOnly: true });
export function privateFile(file) {
  const s = lstatSync(file);
  if (!s.isFile() || s.mode & 0o077 || s.uid !== process.getuid()) throw Error("private_review_required");
  return JSON.parse(readFileSync(file, "utf8"));
}
export function authorize(cfg, action = "audit") {
  jobRight({ file: cfg.file, job: "review" }, "review", "review");
  const p = policy(cfg.file);
  requireRight(cfg.file, p.jobs.review.creator, action);
  return p;
}
function approved(cfg) {
  const p = authorize(cfg);
  const routes = new Map();
  for (const path of cfg.inboxes) {
    const c = privateFile(path),
      a = c.access,
      r = p.routes[a.route];
    if (
      a.file !== cfg.file ||
      r?.platform !== c.platform ||
      a.realm !== r.realm ||
      !!a.direct !== !!r.direct ||
      !r.allow.includes("chat") ||
      r.disabled?.includes("chat") ||
      (a.direct && !r.only)
    )
      continue;
    routes.set(a.route, c);
  }
  return routes;
}
export function authorized(cfg, e) {
  try {
    if (e.route === "wecom") {
      authorize(cfg);
      jobRight({ file: cfg.file, job: "wecom" }, "wecom", "notify");
      return cfg.outbound === true && e.platform === "wecom";
    }
    const c = approved(cfg).get(e.route);
    if (!c || e.platform !== c.platform) return false;
    const p = policy(cfg.file),
      r = { ...c.access, platform: c.platform, actor: e.subject, conversation: e.room };
    for (const right of new Set([
      "chat",
      ...(e.rights || []),
      ...(e.tools || []).flatMap((t) => t.rights || []),
      ...(e.sent || []).flatMap((t) => t.rights || []),
    ]))
      decide(p, r, right);
    return true;
  } catch {
    return false;
  }
}
export function eventScope(c, entry) {
  const { source } = JSON.parse(entry.envelope);
  const r = principal(c, source);
  const scope = hash(r.realm + r.conversation);
  const rights = snapshot(c, source);
  return {
    id: entry.id,
    subject: r.actor,
    room: r.conversation,
    actor: hash(r.realm + r.actor),
    rights,
    route: r.route,
    platform: c.platform,
    scope,
  };
}
function answer(c, text) {
  if (typeof text !== "string" || !text.startsWith("a2ui:")) return text;
  try {
    const view = loadView(c.stateDir, text);
    const surface = view.messages[0].createSurface;
    if (surface.dataModel?.control) return view.title;
    return JSON.stringify(view);
  } catch {
    return "[无法读取历史卡片]";
  }
}
function bindings(c) {
  const route = source(c.eventType || c.platform + ".feedback"),
    out = [[c.rule, route.eventType]];
  if (c.bugGovernance?.queryRule && route.queryType) out.push([c.bugGovernance.queryRule, route.queryType]);
  return out;
}
function link(hub, c, card) {
  return bindings(c).flatMap(([rule, type]) => {
    return hub
      .prepare(
        `SELECT e.id,e.subject FROM cards k JOIN run_events re ON re.run_id=k.run_id JOIN events e ON e.id=re.event_id WHERE k.id=? AND k.rule=? AND e.source=? AND e.type=?`,
      )
      .all(card, rule, c.access.source, type);
  });
}
export function ingest(cfg, db, { backfill = 0 } = {}) {
  const routes = approved(cfg);
  const dir = lstatSync(cfg.feed);
  if (!dir.isDirectory() || dir.mode & 0o077 || dir.uid !== process.getuid()) throw Error("private_feed_required");
  prune(db);
  const hub = readOnly(cfg.hub),
    opened = new Map();
  const open = (c) => {
    if (!opened.has(c)) opened.set(c, readOnly(join(c.stateDir, "feedback.sqlite")));
    return opened.get(c);
  };
  let collected = 0;
  try {
    for (const name of readdirSync(cfg.feed)) {
      if (!/^[0-9a-f-]{36}(?:\.json)?$/.test(name)) continue;
      const file = join(cfg.feed, name);
      if (Date.now() - lstatSync(file).mtimeMs > 30 * 86400000) {
        unlinkSync(file);
        continue;
      }
      if (!name.endsWith(".json")) continue;
      const e = privateFile(file);
      try {
        if (e.route === "wecom" && e.event === "send" && authorized(cfg, e)) {
          accept(db, {
            ...e,
            id: hash(JSON.stringify([e.platform, e.id, e.scope])),
            scope: hash("wecom:" + e.scope),
            rights: ["notify"],
          });
        } else {
          const c = routes.get(e.route);
          if (!c || c.platform !== e.platform || c.reviewHook !== cfg.feed) {
            unlinkSync(file);
            continue;
          }
          if (e.oauthInbox) {
            if (
              !c.access.direct ||
              e.event !== "receive" ||
              !/^[a-f0-9]{64}$/.test(e.oauthInbox) ||
              !/^[a-f0-9]{64}$/.test(e.thread)
            )
              throw Error("invalid_review_source");
            const remote = readOnly(join(c.stateDir, "remote", e.oauthInbox, "feedback.sqlite"));
            try {
              const entry = remote.prepare("SELECT id,envelope FROM feedback WHERE id=?").get(e.id);
              const message = JSON.parse(entry.envelope);
              if (
                message.schema !== "petwins.mcp.request.v1" ||
                !c.allowedConversations.includes(message.source.conversationId)
              )
                throw Error("invalid_review_source");
              const binding = eventScope(c, entry);
              accept(db, {
                ...binding,
                id: hash("oauth" + entry.id),
                scope: hash(binding.scope + e.thread),
                client: "oauth",
                event: "receive",
                at: e.at,
                text: message.message.text,
              });
            } finally {
              remote.close();
            }
            unlinkSync(file);
            collected++;
            continue;
          }
          const inbox = open(c);
          const entries =
            e.event === "send" && !e.id
              ? link(hub, c, e.card).flatMap((v) =>
                  inbox.prepare("SELECT id,envelope FROM feedback WHERE hub_event=?").all(v.id),
                )
              : inbox.prepare("SELECT id,envelope FROM feedback WHERE id=?").all(e.id);
          for (const entry of entries) {
            const binding = eventScope(c, entry);
            const { source, ...data } = e;
            accept(db, {
              ...data,
              ...binding,
              rights: e.rights ?? binding.rights,
              text: e.event === "send" ? answer(c, e.text) : e.text,
              call: name,
            });
          }
        }
        unlinkSync(file);
        collected++;
      } catch (err) {
        if (err.message === "access_denied") unlinkSync(file);
        else throw err;
      }
    }
    if (backfill) {
      if (!Number.isInteger(backfill) || backfill < 1 || backfill > 24) throw Error("invalid_window");
      for (const c of routes.values()) {
        const inbox = open(c);
        const rows = bindings(c).flatMap(([rule, type]) =>
          hub
            .prepare(
              `SELECT e.id,e.received_at,r.id run,r.finished_at,r.error,r.state FROM events e JOIN run_events re ON re.event_id=e.id JOIN runs r ON r.id=re.run_id WHERE e.source=? AND e.type=? AND r.rule=? AND e.received_at>=? AND r.finished_at IS NOT NULL ORDER BY e.received_at`,
            )
            .all(c.access.source, type, rule, new Date(Date.now() - 3600000 * backfill).toISOString())
            .map((v) => ({ ...v, rule })),
        );
        for (const row of rows) {
          const entry = inbox.prepare("SELECT id,envelope FROM feedback WHERE hub_event=?").get(row.id);
          if (!entry) continue;
          let base;
          try {
            base = eventScope(c, entry);
          } catch {
            continue;
          }
          const { message } = JSON.parse(entry.envelope);
          accept(db, {
            ...base,
            event: "receive",
            text: message.text,
            at: Date.parse(row.received_at),
            historical: true,
          });
          for (const card of hub
            .prepare("SELECT id,version,text,title,result FROM cards WHERE run_id=? AND rule=?")
            .all(row.run, row.rule))
            accept(db, {
              ...base,
              event: "send",
              card: card.id,
              version: card.version,
              text: answer(c, card.result || card.text),
              title: card.title,
              at: Date.parse(row.finished_at),
              result: "ok",
              historical: true,
            });
          if (row.error)
            accept(db, { ...base, event: "run", error: row.error, at: Date.parse(row.finished_at), result: "failed" });
          if (
            inbox
              .prepare("pragma table_info(feedback_activity)")
              .all()
              .some((r) => r.name === "elapsed")
          )
            for (const t of inbox
              .prepare("SELECT rowid,tool,started,result,elapsed FROM feedback_activity WHERE id=?")
              .all(entry.id))
              accept(db, {
                ...base,
                event: "tool",
                tool: t.tool,
                at: t.started,
                result: t.result,
                elapsed: t.elapsed,
                call: t.rowid,
              });
        }
      }
    }
    return collected;
  } finally {
    for (const i of opened.values()) i.close();
    hub.close();
  }
}
