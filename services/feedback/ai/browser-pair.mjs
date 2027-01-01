// A code identifies a browser challenge. Only the initiating browser has the independent poll cookie.
import { DatabaseSync } from "node:sqlite";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { loadPlan } from "../../../packages/a2ui/pages.mjs";
import { hash, deny } from "../../../platforms/core/access.mjs";
import { checkGrant } from "./operation-scope.mjs";
import { checkControl } from "./controls.mjs";

const token = () => randomBytes(32).toString("hex");
const valid = (s) => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);
const scope = (plan) => hash(JSON.stringify([plan.realm, plan.scope, plan.route, plan.grant]));
function codeFor(secret) {
  const bytes = Buffer.from(hash("code:" + secret), "hex").subarray(0, 10);
  const value = Array.from(bytes, (n) => "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[n % 32]).join("");
  return value.slice(0, 5) + "-" + value.slice(5);
}
function transaction(dir, work) {
  const db = new DatabaseSync(join(dir, "controls.sqlite"));
  try {
    db.exec(`PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS dot_pairs(ticket TEXT PRIMARY KEY,code TEXT UNIQUE,id TEXT,approved INT,expires INT);
      CREATE TABLE IF NOT EXISTS dot_devices(key TEXT PRIMARY KEY,scope TEXT,expires INT);
      BEGIN IMMEDIATE;`);
    const value = work(db);
    db.exec("COMMIT");
    return value;
  } finally {
    db.close();
  }
}

export function approveBrowser(c, actor, binding, code) {
  return transaction(c.viewStore, (db) => {
    const row = db
      .prepare("SELECT id,ticket FROM dot_pairs WHERE code=? AND approved=0 AND expires>unixepoch()")
      .get(hash(code));
    if (!row) deny();
    const plan = loadPlan(c.viewStore, row.id);
    if (plan.source !== "control" || plan.grant !== binding.grant || plan.thread !== binding.thread) deny();
    checkGrant(c, actor, plan);
    checkControl(c, actor, plan.kind);
    db.prepare("UPDATE dot_pairs SET approved=1 WHERE ticket=?").run(row.ticket);
    return row.id;
  });
}
export function paired(dir, plan, device) {
  return (
    valid(device) &&
    transaction(
      dir,
      (db) =>
        !!db
          .prepare("SELECT 1 FROM dot_devices WHERE key=? AND scope=? AND expires>unixepoch()")
          .get(hash(device), scope(plan)),
    )
  );
}
export function forgetBrowser(dir, device, pair) {
  if (!valid(device) && !valid(pair)) return;
  transaction(dir, (db) => {
    if (valid(device)) db.prepare("DELETE FROM dot_devices WHERE key=?").run(hash(device));
    if (valid(pair)) db.prepare("DELETE FROM dot_pairs WHERE ticket=?").run(hash(pair));
  });
}
export function pairBrowser(dir, plan, id, op, pair, device) {
  return transaction(dir, (db) => {
    const row =
      valid(pair) &&
      db.prepare("SELECT approved FROM dot_pairs WHERE ticket=? AND id=? AND expires>unixepoch()").get(hash(pair), id);
    if (row?.approved) {
      db.prepare("DELETE FROM dot_pairs WHERE ticket=?").run(hash(pair));
      if (valid(device)) db.prepare("DELETE FROM dot_devices WHERE key=?").run(hash(device));
      const next = token();
      db.prepare("INSERT INTO dot_devices VALUES(?,?,unixepoch()+2592000)").run(hash(next), scope(plan));
      return { status: 200, device: next, data: { paired: true } };
    }
    if (op === "pair_poll") {
      if (!row) deny(410);
      return { status: 202 };
    }
    if (!row) {
      db.exec("DELETE FROM dot_pairs WHERE expires<=unixepoch();DELETE FROM dot_devices WHERE expires<=unixepoch()");
      if (db.prepare("SELECT COUNT(*) n FROM dot_pairs WHERE id=?").get(id).n >= 12) deny(429);
      pair = token();
      db.prepare("INSERT INTO dot_pairs VALUES(?,?,?,0,unixepoch()+300)").run(hash(pair), hash(codeFor(pair)), id);
    }
    return { status: 200, pair, data: { code: codeFor(pair) } };
  });
}
