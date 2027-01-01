// Store facts separately from the immutable, content-addressed link to a collection.
import { DatabaseSync } from "node:sqlite";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { chmodSync } from "node:fs";
import { z } from "zod";
import { hash } from "../../../platforms/core/rbac.mjs";
import { origin, savePlan } from "../../../packages/a2ui/pages.mjs";
import { cardLayout, compose } from "../../../packages/a2ui/design.mjs";
import { saveView } from "@agent-autoloop/a2ui";
import { reportTable } from "./operations-view.mjs";

export function workspace(c, fn) {
  const file = join(c.viewStore, "workspace.sqlite");
  const db = new DatabaseSync(file);
  try {
    chmodSync(file, 0o600);
    db.exec(
      "PRAGMA busy_timeout=4000; BEGIN IMMEDIATE;" +
        "CREATE TABLE IF NOT EXISTS collections(id TEXT PRIMARY KEY,space TEXT,name TEXT,columns TEXT,UNIQUE(space,name));" +
        "CREATE TABLE IF NOT EXISTS facts(collection TEXT,item TEXT,version INTEGER,data TEXT,evidence TEXT,PRIMARY KEY(collection,item,version));" +
        "CREATE TABLE IF NOT EXISTS corrections(token TEXT PRIMARY KEY,collection TEXT,item TEXT,version INTEGER,data TEXT,evidence TEXT,expires INTEGER);" +
        "CREATE TABLE IF NOT EXISTS preferences(owner TEXT PRIMARY KEY,data TEXT);",
    );
    const result = fn(db);
    db.exec("COMMIT");
    return result;
  } finally {
    db.close();
  }
}
export const preferenceSchema = z
  .object({
    length: z.enum(["brief", "detailed", "auto"]).optional(),
    presentation: z.enum(["text", "card", "auto"]).optional(),
    language: z.enum(["zh", "en", "auto"]).optional(),
  })
  .strict();
export function preferences(c, user, changes) {
  const owner = hash(JSON.stringify([c.access.realm, user]));
  return workspace(c, (db) => {
    const current = JSON.parse(db.prepare("SELECT data FROM preferences WHERE owner=?").get(owner)?.data || "{}");
    if (!changes) return current;
    const next = preferenceSchema.parse({ ...current, ...changes });
    db.prepare("INSERT OR REPLACE INTO preferences VALUES(?,?)").run(owner, JSON.stringify(next));
    return next;
  });
}
export function selectPeople(rows, me, { people = "team", role, sender }, roles = []) {
  const items = [];
  let unknown = 0;
  for (const row of rows) {
    if (!row.sender) {
      unknown++;
      continue;
    }
    if (
      (people === "others" && row.sender === me) ||
      (people === "self" && row.sender !== me) ||
      (sender && sender !== row.sender)
    )
      continue;
    if (role) {
      const at = roles.filter((r) => r.id === row.sender && r.from <= row.at && (r.to === undefined || r.to > row.at));
      if (!at.length) {
        unknown++;
        continue;
      }
      if (!at.some((r) => r.role === role)) continue;
    }
    items.push(row);
  }
  return { items, unknown };
}
const label = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .regex(/^[^\p{Cc}|]+$/u);
const cell = z
  .string()
  .trim()
  .min(1)
  .max(240)
  .regex(/^[^\p{Cc}]+$/u);
export const tableInput = {
  name: label.optional(),
  columns: z.array(label).min(2).max(12).optional(),
  rows: z
    .array(
      z
        .object({
          values: z.array(cell).min(2).max(12),
          quote: z.string().trim().min(1).max(800),
          ref: z.string().length(64).optional(),
        })
        .strict(),
    )
    .min(1)
    .max(100)
    .optional(),
  query: z.string().max(120).optional(),
  history: cell.optional(),
  confirm: z.string().max(64).optional(),
  offset: z.number().int().min(0).optional(),
};
const spaceOf = (c, g) => hash(JSON.stringify([c.access.realm, g.chat]));
function planFor(c, g, id) {
  return { source: "library", scope: g.chat, realm: c.access.realm, id, detail: Boolean(g.detail) };
}
const link = (c, g, id) => origin + "/v/" + savePlan(c.viewStore, planFor(c, g, id));
function latest(db, id) {
  return db
    .prepare(
      "SELECT f.* FROM facts f JOIN (SELECT item, max(version) AS version FROM facts WHERE collection=? GROUP BY item) l USING(item,version) WHERE f.collection=? ORDER BY f.rowid",
    )
    .all(id, id);
}
const decode = (r) => ({ values: JSON.parse(r.data), version: r.version, source: JSON.parse(r.evidence) });
function writeRows(db, id, columns, rows, source) {
  db.exec("DELETE FROM corrections WHERE expires<unixepoch()");
  const conflicts = [];
  let added = 0;
  const select = db.prepare("SELECT * FROM facts WHERE collection=? AND item=? ORDER BY version DESC LIMIT 1");
  for (const { values, quote, ref } of rows) {
    const proof = typeof source === "function" ? source(ref) : source;
    if (
      !proof?.text?.includes(quote) ||
      values.length !== columns.length ||
      values.some((v) => !quote.includes(v)) ||
      quote.includes("\n")
    )
      throw Error("missing_evidence");
    const item = values[0].normalize("NFC"),
      data = JSON.stringify(values);
    const current = select.get(id, item);
    if (current?.data === data) continue;
    const evidence = JSON.stringify({
      id: proof.id,
      at: proof.at,
      sender: proof.sender,
      requestedBy: proof.requestedBy || proof.sender,
      quote,
    });
    if (!current) {
      db.prepare("INSERT INTO facts VALUES(?,?,1,?,?)").run(id, item, data, evidence);
      added++;
      continue;
    }
    const token = randomBytes(10).toString("hex");
    db.prepare("INSERT INTO corrections VALUES(?,?,?,?,?,?,unixepoch()+600)").run(
      token,
      id,
      item,
      current.version,
      data,
      evidence,
    );
    conflicts.push({ before: JSON.parse(current.data), after: values, confirm: "确认更正 " + token });
  }
  return { added, conflicts };
}
function correct(db, id, confirm, proof) {
  const token = /^确认更正 ([0-9a-f]{20})$/.exec(confirm)?.[1];
  if (!token || proof?.text.trim().replace(/^@_user_\d+\s*/, "") !== confirm)
    throw Error("explicit_confirmation_required");
  const row = db
    .prepare("DELETE FROM corrections WHERE token=? AND collection=? AND expires>=unixepoch() RETURNING *")
    .get(token, id);
  if (
    !row ||
    JSON.parse(row.evidence).requestedBy !== proof.sender ||
    db.prepare("SELECT max(version) AS version FROM facts WHERE collection=? AND item=?").get(id, row.item).version !==
      row.version
  )
    throw Error("stale_confirmation");
  const evidence = { ...JSON.parse(row.evidence), confirmedBy: proof.sender, confirmation: proof.id };
  db.prepare("INSERT INTO facts VALUES(?,?,?,?,?)").run(
    id,
    row.item,
    row.version + 1,
    row.data,
    JSON.stringify(evidence),
  );
  return { corrected: 1 };
}
export function library(c, g, input, source, binding) {
  const { name, columns, rows, confirm, history, query = "", offset = 0 } = z.object(tableInput).strict().parse(input);
  const space = spaceOf(c, g);
  return workspace(c, (db) => {
    if (!name) {
      if (rows || confirm) throw Error("missing_table");
      return {
        tables: db
          .prepare("SELECT * FROM collections WHERE space=? ORDER BY name")
          .all(space)
          .map((t) => ({ name: t.name, columns: JSON.parse(t.columns), url: link(c, g, t.id) })),
      };
    }
    const id = hash(JSON.stringify([space, name]));
    const current = db.prepare("SELECT columns FROM collections WHERE id=? AND space=?").get(id, space);
    if (!current) {
      if (!rows || !columns || new Set(columns).size !== columns.length) throw Error("unknown_table");
      db.prepare("INSERT INTO collections VALUES(?,?,?,?)").run(id, space, name, JSON.stringify(columns));
    } else if (columns && current.columns !== JSON.stringify(columns)) throw Error("schema_conflict");
    const fields = current ? JSON.parse(current.columns) : columns;
    if (confirm && rows) throw Error("separate_confirmation_required");
    const change = rows ? writeRows(db, id, fields, rows, source) : confirm ? correct(db, id, confirm, source) : {};
    if (
      binding?.maxRows &&
      db.prepare("SELECT count(*) n FROM facts WHERE collection=? AND version=1").get(id).n > binding.maxRows
    )
      throw Error("collection_limit");
    const data = latest(db, id)
      .map(decode)
      .filter((r) => r.values.some((v) => v.toLowerCase().includes(query.toLowerCase())));
    return {
      name,
      columns: fields,
      group: g.name,
      url: link(c, g, id),
      total: data.length,
      rows: data.slice(offset, offset + 50),
      ...change,
      ...(history
        ? {
            revisions: db
              .prepare("SELECT * FROM facts WHERE collection=? AND item=? ORDER BY version DESC LIMIT 50")
              .all(id, history.normalize("NFC"))
              .map(decode),
          }
        : {}),
    };
  });
}
function grid(headers, rows) {
  const t = reportTable("", headers, rows);
  return [...t.header, ...t.lines].join("\n");
}
const when = (ms) => new Date(ms + 28800000).toISOString().slice(0, 16).replace("T", " ");
export function libraryPage(c, plan) {
  const g = c.library?.groups.find((g) => g.chat === plan.scope);
  if (!g || plan.realm !== c.access.realm || Boolean(g.detail) !== plan.detail) throw Error("access_denied");
  return workspace(c, (db) => {
    const t = db.prepare("SELECT * FROM collections WHERE id=? AND space=?").get(plan.id, spaceOf(c, g));
    if (!t) throw Error("access_denied");
    const records = latest(db, t.id).map(decode),
      columns = JSON.parse(t.columns);
    const layout = cardLayout("reply", t.name);
    layout.children.push(
      layout.text(
        "intro",
        "来自「" + g.name + "」群的消息，共 " + records.length + " 条。可搜索" + columns.slice(0, 2).join("或") + "。",
      ),
      layout.text(
        "table",
        grid(
          [...columns, "消息时间（北京时间）", "消息原文"],
          records.map((r) => [...r.values, when(r.source.at), r.source.quote]),
        ),
      ),
    );
    const changes = db
      .prepare("SELECT * FROM facts WHERE collection=? AND version>1 ORDER BY rowid DESC LIMIT 100")
      .all(t.id)
      .map(decode);
    if (changes.length)
      layout.children.push(
        layout.text(
          "changes",
          "## 最近更正\n" +
            grid(
              [...columns, "版本", "消息原文"],
              changes.map((r) => [...r.values, r.version, r.source.quote]),
            ),
        ),
      );
    return { live: true, title: t.name, document: true, surface: layout.view().messages[0] };
  });
}
export function projection(c, table) {
  const g = c.library.groups.find((g) => g.chat === table.chat);
  if (!g || !g.detail || hash(g.chat) !== c.allowedConversations?.[0]) throw Error("invalid_projection");
  return workspace(c, (db) => {
    const t = db.prepare("SELECT * FROM collections WHERE space=? AND name=?").get(spaceOf(c, g), table.name);
    if (!t || t.columns !== JSON.stringify(table.columns)) throw Error("invalid_projection");
    return Object.fromEntries(latest(db, t.id).map((r) => decode(r).values));
  });
}
const measure = z.object({ label, value: z.number().finite(), unit: label.optional() }).strict();
export const answerInput = {
  delivery: z.enum(["auto", "inline", "page"]).optional(),
  title: label,
  answer: z.string().trim().min(1).max(600),
  blocks: z
    .array(
      z.discriminatedUnion("type", [
        z.object({ type: z.literal("text"), text: z.string().trim().min(1).max(6000) }).strict(),
        z
          .object({
            type: z.literal("table"),
            headers: z.array(label).min(2).max(12),
            rows: z.array(z.array(cell).min(2).max(12)).min(1).max(100),
          })
          .strict(),
        ...["metrics", "trend", "ranking", "funnel"].map((type) =>
          z
            .object({
              type: z.literal(type),
              label,
              items: z
                .array(measure)
                .min(1)
                .max(type === "metrics" ? 4 : 30),
            })
            .strict(),
        ),
      ]),
    )
    .min(1)
    .max(12),
};
export function notice(c, title, answer, url, button) {
  const layout = cardLayout("reply", title);
  layout.children.push(layout.text("answer", answer), layout.link("open_report", button, url, true));
  return { url, uiCards: [{ title, text: saveView(c.stateDir, layout.view()) }] };
}
export function composeAnswer(c, scope, input) {
  const { title, answer, blocks, delivery } = z.object(answerInput).strict().parse(input);
  const layout = cardLayout("operations", title);
  layout.children.push(layout.text("summary", answer));
  const charts = [];
  for (const [i, b] of blocks.entries()) {
    if (b.type === "text" || b.type === "table") {
      if (b.type === "table" && b.rows.some((row) => row.length !== b.headers.length)) throw Error("invalid_table");
      layout.children.push(layout.text("section_" + i, b.type === "text" ? b.text : grid(b.headers, b.rows)));
    } else {
      const component = { metrics: "MetricStrip", trend: "Trend", ranking: "Ranking", funnel: "Funnel" }[b.type];
      charts.push([
        i + 1,
        {
          component,
          payload:
            b.type === "metrics"
              ? { items: b.items }
              : { label: b.label, type: { trend: "line", ranking: "bar", funnel: "funnel" }[b.type], values: b.items },
        },
      ]);
    }
  }
  const view = layout.view();
  for (const b of blocks)
    if (
      b.type === "funnel" &&
      (b.items.length < 2 || b.items.some((m, i) => m.value < 0 || (i > 0 && m.value > b.items[i - 1].value)))
    )
      throw Error("invalid_funnel");
  for (const [position, block] of charts) compose(view, [block], position);
  const bytes = Buffer.byteLength(JSON.stringify(view));
  if (bytes > 200000) throw Error("document_too_large");
  if (delivery === "auto" || delivery === "inline") {
    const fits = bytes <= 12000 && blocks.filter((b) => b.type === "table").length <= 5;
    if (fits) {
      if (delivery === "inline") view.messages[0].createSurface.dataModel.inline = true;
      return { uiCards: [{ title, text: saveView(c.stateDir, view) }] };
    }
    if (delivery === "inline") throw Error("inline_answer_too_large");
  }
  const url = origin + "/v/" + savePlan(c.viewStore, { source: "document", scope, title, surface: view.messages[0] });
  return notice(c, title, answer, url, "查看详情");
}
