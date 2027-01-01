import { cardHash } from "../../kernel/credentials.ts";
// Only explicitly permitted application data belongs in the encrypted recovery log.

import {
  readFileSync,
  writeFileSync,
  statSync,
  rmSync,
  mkdirSync,
  renameSync,
  readdirSync,
  copyFileSync,
  constants,
  lstatSync,
} from "node:fs";
import { join, relative, dirname, resolve } from "node:path";
import { DatabaseSync, backup } from "node:sqlite";

import { createHash } from "node:crypto";
import { delta, replay, position, apply } from "./facts.mjs";
const digest = (b) => createHash("sha256").update(b).digest("hex");
const queue = ".local/state/petwins-feedback-ai/enterprise-bugs/governance/queue.sqlite";
const files = [
  queue,
  ".config/maozai-mcp/auth.sqlite",
  ".config/petwins-feedback-bot/review.sqlite",
  ".config/petwins-feedback-bot/access.json",
  ".config/petwins-feedback-bot/access.json.audit",
  ".local/state/agent-autoloop/github-pr-notify/cursor.json",
  ".local/state/agent-autoloop/ithaca-results/results.sqlite",
  ".local/state/petwins-feedback-ai/issue258/pr-monitored-repositories.json",
];
const roots = [
  ".local/state/petwins-feedback-ai/enterprise",
  ".local/state/petwins-feedback-ai/slack",
  ".local/state/petwins-feedback-bot/enterprise",
  ".local/state/petwins-feedback-bot/ops-views",
  ".config/petwins-feedback-bot/access-conversations",
  ...["private", "ops", "team", "members", "bugs"].map((x) => ".local/state/petwins-feedback-ai/enterprise-" + x),
];
export function permitted(name) {
  if (name === queue) return true;
  return (
    typeof name === "string" &&
    !name.split("/").some((x) => !x || x === ".." || x === "." || ["logs", "worker.lock", "governance"].includes(x)) &&
    (files.includes(name) ||
      (roots.some((x) => name.startsWith(x + "/")) && !/(-wal|-shm|-journal|\.log|\.lock|\.tmp|\.pid)$/.test(name)))
  );
}
function* scan(home, dir) {
  for (const e of readdirSync(join(home, dir), { withFileTypes: true })) {
    const name = join(dir, e.name);
    if (!permitted(name)) continue;
    if (e.isDirectory()) yield* scan(home, name);
    else if (e.isFile()) yield name;
  }
}
function sizeTime(p) {
  const f = statSync(p, { throwIfNoEntry: false });
  return f ? [f.size, f.mtimeMs, f.ino].join(":") : "";
}
function dbFile(p) {
  return /\.(sqlite|db)$/.test(p);
}
export function readDb(path, cb) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return cb(db);
  } finally {
    db.close();
  }
}
export async function capture(c, after, known, cache) {
  const log = readDb(c.db, (db) => delta(db, after));
  const blobs = {},
    manifest = {};
  const list = files.slice();
  for (const root of roots)
    if (lstatSync(join(c.home, root), { throwIfNoEntry: false })?.isDirectory()) list.push(...scan(c.home, root));
  for (const name of list) {
    const path = join(c.home, name);
    if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) continue;
    const id = sizeTime(path) + (dbFile(path) ? sizeTime(path + "-wal") : "");
    const prior = cache.get(name);
    if (prior?.id === id && prior.hash === known[name]) {
      manifest[name] = prior.hash;
      continue;
    }
    let buf;
    if (dbFile(path)) {
      const db = new DatabaseSync(path, { readOnly: true });
      const tmp = join(c.base, "snapshot-" + digest(name));
      try {
        await backup(db, tmp);
        buf = readFileSync(tmp);
      } finally {
        db.close();
        rmSync(tmp, { force: true });
      }
    } else buf = readFileSync(path);
    const hash = digest(buf);
    cache.set(name, { id, hash });
    manifest[name] = hash;
    if (known[name] !== hash) blobs[name] = buf.toString("base64");
  }

  return { log, manifest, blobs };
}
function replace(home, name, buf) {
  if (!permitted(name)) throw Error("invalid_file");
  const path = resolve(home, name);
  let dir = home;
  for (const part of dirname(relative(home, path)).split("/")) {
    dir = join(dir, part);
    if (!lstatSync(dir, { throwIfNoEntry: false })) mkdirSync(dir, { mode: 0o700 });
    if (!lstatSync(dir).isDirectory()) throw Error("unsafe_parent");
  }
  const tmp = path + ".incoming";
  rmSync(tmp, { force: true });
  writeFileSync(tmp, buf, { flag: "wx", mode: 0o600 });
  if (dbFile(path)) for (const suffix of ["-wal", "-shm", "-journal"]) rmSync(path + suffix, { force: true });
  renameSync(tmp, path);
}

// Keep the unconfirmed suffix for audit. Never concatenate two writers' histories.
function open(c) {
  const db = new DatabaseSync(c.db);
  const secret = readFileSync(join(dirname(c.db), "master.key"), "utf8").trim();
  db.function("card_hash", { deterministic: true }, (id, at) => cardHash({ secret }, id, at));
  return db;
}
function restorePrefix(c, after) {
  const base = join(c.base, "seed.db");
  if (after < readDb(base, position) || after > readDb(c.db, position)) throw Error("missing_prefix");
  const file = c.db + ".retired-" + Date.now();
  const temp = c.db + ".rebuild";
  for (const end of ["", "-wal", "-shm"]) rmSync(temp + end, { force: true });
  copyFileSync(base, temp, constants.COPYFILE_FICLONE);
  const fresh = open({ ...c, db: temp });
  try {
    readDb(c.db, (old) => {
      while (position(fresh) < after) {
        const n = position(fresh),
          block = delta(old, n);
        block.rows = block.rows.slice(0, after - n);
        if (!block.rows.length) throw Error("missing_facts");
        apply(fresh, block);
      }
    });
    fresh.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  } finally {
    fresh.close();
  }
  const old = open(c);
  try {
    old.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  } finally {
    old.close();
  }
  copyFileSync(c.db, file, constants.COPYFILE_FICLONE);
  for (const suffix of ["-wal", "-shm"]) rmSync(c.db + suffix, { force: true });
  renameSync(temp, c.db);
}
export function restore(c, { log, manifest, blobs }, known) {
  for (const [name, data] of Object.entries(blobs)) {
    if (!permitted(name) || digest(Buffer.from(data, "base64")) !== manifest[name]) throw Error("invalid_snapshot");
  }
  let db = open(c);
  try {
    try {
      replay(db, log);
      if (position(db) > log.after + log.rows.length) throw Error("divergent_log");
    } catch (e) {
      if (e.message !== "divergent_log") throw e;
      db.close();
      restorePrefix(c, log.after);
      db = open(c);
      apply(db, log);
    }
  } finally {
    if (db.isOpen) db.close();
  }
  for (const [name, data] of Object.entries(blobs)) replace(c.home, name, Buffer.from(data, "base64"));
  for (const name of Object.keys(known))
    if (!manifest[name] && permitted(name) && roots.some((root) => name.startsWith(root + "/")))
      rmSync(join(c.home, name), { force: true });
}
