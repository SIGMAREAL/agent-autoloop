import { cardHash } from "../../kernel/credentials.ts";
// Only a standby with a pinned client certificate may read snapshots over the tailnet.
import { createServer, request } from "node:https";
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
import { gzipSync, gunzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import { delta, apply, position } from "./facts.mjs";
const digest = (b) => createHash("sha256").update(b).digest("hex");
const files = [
  ".config/maozai-mcp/auth.sqlite",
  ".config/petwins-feedback-bot/review.sqlite",
  ".config/petwins-feedback-bot/access.json",
  ".config/petwins-feedback-bot/access.json.audit",
  ".local/state/agent-autoloop/github-pr-notify/cursor.json",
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
function readDb(path, cb) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return cb(db);
  } finally {
    db.close();
  }
}
export function source(c, lease) {
  const cache = new Map();
  let locked = false;
  const server = createServer({ ...c.tls, requestCert: true, rejectUnauthorized: true }, async (req, res) => {
    const fail = () => res.writeHead(503).end();
    const epoch = lease();
    if (
      !epoch ||
      req.method !== "POST" ||
      req.url !== "/snapshot" ||
      locked ||
      Number(req.headers["content-length"] ?? Infinity) > 1024 * 1024
    )
      return fail();
    locked = true;
    try {
      const parts = [];
      for await (const chunk of req) parts.push(chunk);
      const { after, known, term } = JSON.parse(Buffer.concat(parts));
      if (term !== epoch || !Number.isSafeInteger(after) || after < 0) return fail();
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
      if (epoch !== lease()) return fail();
      res.end(gzipSync(JSON.stringify({ log, manifest, blobs, epoch }), { level: 1 }));
    } catch {
      fail();
    } finally {
      locked = false;
    }
  });
  server.requestTimeout = 15000;
  return server.listen(c.syncPort, c.address);
}
function fetchState(c, body) {
  return new Promise((ok, no) => {
    const r = request(
      {
        host: c.peerAddress,
        port: c.syncPort,
        path: "/snapshot",
        method: "POST",
        ...c.tls,
        rejectUnauthorized: true,
        agent: false,
        signal: AbortSignal.timeout(30000),
        headers: { "content-length": Buffer.byteLength(body) },
      },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          no(Error("no_snapshot"));
          return;
        }
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("error", no);
        res.on("end", () => ok(Buffer.concat(chunks)));
      },
    );
    r.on("error", no);
    r.end(body);
  });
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
export async function synchronize(c, term, valid) {
  const after = readDb(c.db, position);
  const bytes = await fetchState(c, JSON.stringify({ after, known: c.known, term }));
  const { log, manifest, blobs, epoch } = JSON.parse(gunzipSync(bytes, { maxOutputLength: 128 * 1024 * 1024 }));
  if (!valid() || epoch !== term || log.after !== after) throw Error("role_changed");
  const dst = new DatabaseSync(c.db);
  const secret = readFileSync(join(dirname(c.db), "master.key"), "utf8").trim();
  dst.function("card_hash", { deterministic: true }, (id, at) => cardHash({ secret }, id, at));
  try {
    apply(dst, log);
  } catch (error) {
    dst.close();
    if (error.message !== "divergent_log") throw error;
    // A former leader may have an unreplicated suffix. Preserve it and replay from the common snapshot.
    const base = join(c.base, "seed.db");
    if (after <= readDb(base, position)) throw error;
    const file = c.db + ".retired-" + Date.now();
    copyFileSync(base, c.db + ".seed", constants.COPYFILE_FICLONE);
    for (const suffix of ["-wal", "-shm", ""])
      if (statSync(c.db + suffix, { throwIfNoEntry: false })) renameSync(c.db + suffix, file + suffix);
    renameSync(c.db + ".seed", c.db);
    c.known = {};
    return false;
  } finally {
    if (dst.isOpen) dst.close();
  }
  for (const [name, value] of Object.entries(blobs)) {
    const data = Buffer.from(value, "base64");
    if (digest(data) !== manifest[name]) throw Error("invalid_snapshot");
    replace(c.home, name, data);
  }
  for (const name of Object.keys(c.known))
    if (!manifest[name] && permitted(name) && roots.some((x) => name.startsWith(x + "/")))
      rmSync(join(c.home, name), { force: true });
  c.known = manifest;
  return !log.more;
}
