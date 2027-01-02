// Page reactions have no path to the approval or control dispatchers.
import { DatabaseSync } from "node:sqlite";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { hash, deny } from "../../../platforms/core/access.mjs";
import { ratings, quickReasons, optionsFor } from "../../../packages/a2ui/answer-rating.mjs";
import { privateData } from "./tools.mjs";
const day = 86400000;
const path = (dir) => join(dir, "page-ratings.sqlite");
function scenario(plan) {
  if (plan.source === "confirmation") return "bugs";
  if (plan.source === "order" || plan.feed === "pulls") return "development";
  if (plan.source === "invitations") return "invitations";
  if (plan.source === "library") return "assets";
  if (plan.source === "control")
    return plan.kind === "invite" ? "invitations" : plan.kind === "access" ? "access" : "business";
  if (plan.source === "document") return "reply";
  return "statistics";
}
function validated(value) {
  if (!value || Object.keys(value).sort().join(",") !== "note,rating,tags") deny(400);
  const { rating, tags, note } = value;
  if (
    typeof rating !== "string" ||
    !Object.hasOwn(ratings, rating) ||
    !Array.isArray(tags) ||
    tags.length > 6 ||
    tags.some((t) => !optionsFor[rating].includes(t)) ||
    new Set(tags).size !== tags.length ||
    typeof note !== "string" ||
    note.length > 200 ||
    privateData(note) ||
    /https?:|[\x00-\x08\x0b-\x1f]|\d{7,}|(?:token|password|secret)\s*=/i.test(note)
  )
    deny(400);
  return { rating, tags, note: note.trim() };
}
export function ratingFor(dir, id, subject) {
  if (!existsSync(path(dir))) return;
  const db = new DatabaseSync(path(dir), { readOnly: true });
  try {
    const r = db
      .prepare("SELECT value FROM page_ratings WHERE page=? AND actor=? AND at>?")
      .get(hash(id), subject, Date.now() - 30 * day);
    return r ? JSON.parse(r.value) : undefined;
  } finally {
    db.close();
  }
}
export async function rate(dir, id, subject, plan, edits) {
  const input = validated(edits),
    value = JSON.stringify(input);
  const db = new DatabaseSync(path(dir));
  try {
    db.exec(
      "PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS page_ratings(page TEXT,actor TEXT,scenario TEXT,value TEXT,at INTEGER,ref TEXT,PRIMARY KEY(page,actor))",
    );
    db.prepare("DELETE FROM page_ratings WHERE at<=?").run(Date.now() - 30 * day);
    db.prepare(
      "INSERT INTO page_ratings VALUES(?,?,?,?,?,?) ON CONFLICT(page,actor) DO UPDATE SET value=excluded.value,at=excluded.at,ref=excluded.ref WHERE page_ratings.value<>excluded.value",
    ).run(hash(id), subject, scenario(plan), value, Date.now(), hash(JSON.stringify([id, subject, value])));
  } finally {
    db.close();
  }
  await globalThis.autoloopPersist?.();
  return { status: 200, data: input };
}
export function ratingSignals(dir, end) {
  if (!existsSync(path(dir))) return [];
  const db = new DatabaseSync(path(dir));
  try {
    db.prepare("DELETE FROM page_ratings WHERE at<=?").run(Date.now() - 30 * day);
    return db
      .prepare("SELECT ref,scenario,value FROM page_ratings WHERE at>=? AND at<? ORDER BY at DESC LIMIT 500")
      .all(end - 29 * day, end)
      .map(({ ref, scenario, value }) => {
        const { rating, tags, note } = validated(JSON.parse(value));
        return {
          ref,
          scenario,
          reason: "rating",
          trace: { rating: ratings[rating], tags: tags.map((t) => quickReasons[t]), note },
        };
      });
  } finally {
    db.close();
  }
}

// Recheck all selected votes in one read per store before each inference.
export function currentRatings(dir, refs) {
  if (!refs.length) return true;
  if (!existsSync(path(dir))) return false;
  const db = new DatabaseSync(path(dir), { readOnly: true });
  try {
    const rows = db
      .prepare("SELECT ref FROM page_ratings WHERE at>? AND ref IN (SELECT value FROM json_each(?))")
      .all(Date.now() - 30 * day, JSON.stringify(refs));
    return rows.length === refs.length;
  } finally {
    db.close();
  }
}
