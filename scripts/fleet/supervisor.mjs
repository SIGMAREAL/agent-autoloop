import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, openSync, closeSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { once } from "node:events";
import { poolStatus, settings } from "../../services/feedback/ai/pool-protocol.mjs";
import { atomic, link, offer, verified } from "./release.mjs";
import { createJournal } from "./journal.mjs";

process.umask(0o077);
const config = process.argv[2],
  c = settings(config),
  { node, base, home } = c;
if (home !== homedir() || !["book", "mini"].includes(node)) throw Error("wrong_host");
const path = (file) => join(base, file);
const get = (name, fallback) => (existsSync(path(name)) ? JSON.parse(readFileSync(path(name), "utf8")) : fallback);
const log = (event, details = {}) =>
  console.log(JSON.stringify({ at: new Date().toISOString(), event, node, ...details }));
if (process.argv[3] === "status") {
  console.log(JSON.stringify(get("status.json", {}), null, 2));
  process.exit();
}
const session = randomUUID(),
  running = get("running.json");
const app = verified(base, running);
const devConfig = join(home, ".config/petwins-feedback-bot/enterprise-private-ai.json");
if (existsSync(devConfig)) {
  const data = settings(devConfig);
  if (data.development?.delivery && data.development.revision !== running) {
    data.development.revision = running;
    atomic(devConfig, data);
  }
}
const env = {
  ...process.env,
  AGENT_AUTOLOOP_HOME: join(home, ".agent-autoloop"),
  FLEET_PERMIT: path("permit.json"),
  FLEET_SESSION: session,
};
const ai = join(app, "services/feedback/ai");
const own = join(home, ".config/autoloop-fleet");
const jobs = new Map();
let epoch = get("epoch.json", 0),
  deadline = 0,
  leader = false,
  active = false,
  quitting = false,
  peer = "",
  since = 0,
  failed = false,
  lastSync = get("synced.json", 0);
let draining = false;
let nextCheck = 0;
import { reconcile } from "./reconcile.mjs";
const grant = () => (leader && Date.now() < deadline ? epoch : 0);
const journal = createJournal(c, session, grant);
function launch(id, args, guard = true) {
  const file = openSync(path("logs/" + id + ".log"), "a", 0o600);
  const child = spawn(process.execPath, guard ? ["--import", join(app, "scripts/fleet/guard.mjs"), ...args] : args, {
    cwd: app,
    stdio: guard ? ["ignore", file, file, "ipc"] : ["ignore", file, file],
    env,
  });
  closeSync(file);
  child.on("message", (m) => {
    if (!Number.isSafeInteger(m?.persist)) return;
    const reply = (ok) => {
      if (child.connected) child.send({ persist: m.persist, ok }, () => {});
    };
    journal.flush().then(
      () => reply(true),
      (err) => {
        log("persist_failed", { reason: err.code ?? err.message.slice(0, 48) });
        reply(false);
      },
    );
  });
  jobs.set(id, child);
  child.on("exit", (code) => {
    if (jobs.get(id) === child) {
      jobs.delete(id);
      log("exit", { id, code });
    }
  });
}
async function stop(ids) {
  const pending = [];
  for (const id of ids) {
    const child = jobs.get(id);
    if (!child) continue;
    jobs.delete(id);
    pending.push(once(child, "exit"));
    child.kill("SIGTERM");
    setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    }, 3500).unref();
  }
  await Promise.all(pending);
}
function permit(expires) {
  deadline = expires;
  atomic(path("permit.json"), { expires, session });
}
async function demote() {
  leader = false;
  active = false;
  draining = false;
  peer = "";
  await journal.settle();
  permit(0);
  await stop([...jobs.keys()]);
}
function executor(owner) {
  if (jobs.has("peer") || !owner) return;
  const p = path("peer.json");
  atomic(p, {
    ...c.peer,
    revision: running,
    url: "wss://" + c.addresses[owner] + ":" + c.server.port + "/v1/executors",
    caFile: join(own, owner + ".pem"),
  });
  launch("peer", [join(ai, "pool-node.mjs"), p], false);
  peer = owner;
}
function start() {
  if (!grant()) return;
  if (!active) {
    active = true;
    since = Date.now();
    log("promoted", { epoch, running });
  }
  if (!jobs.has("pool")) {
    const file = path("pool.json");
    atomic(file, { ...c.server, revision: running });
    launch("pool", [join(ai, "pool-server.mjs"), file]);
  }
  executor(node);
  for (const { name, args } of c.services)
    if (!jobs.has(name))
      launch(
        name,
        args.map((x) => x.replace("@app", app)),
      );
}
async function healthy() {
  const urls = c.health.map((x) => "http://127.0.0.1:" + x);
  try {
    const all = await Promise.all(urls.map((url) => fetch(url, { signal: AbortSignal.timeout(2500) })));
    for (const r of all) await r.body?.cancel();
    const pool = await poolStatus(c.server.socket);
    return (
      all.every((r) => r.ok) && pool.offline.length < c.server.nodes.length && c.services.every((x) => jobs.has(x.name))
    );
  } catch {
    return false;
  }
}
async function tick() {
  const now = Date.now();
  if (active && !grant()) await demote();
  const ready = offer(running, get("ready.json", running), get("publication.json", null));
  if (get("disabled.json", false)) {
    await demote();
    return;
  }
  if (!leader && failed && now - since > 180000) failed = false;
  const request = {
    node,
    session,
    epoch,
    running,
    ready,
    forwardFrom: running,
    failed,
    drained: draining,
    cursor: journal.cursor(),
    observe: get("observe.json", false),
  };
  const response = await fetch(c.url, {
    method: "POST",
    headers: { authorization: "Bearer " + c.secret, "x-host": node, "content-type": "application/json" },
    body: JSON.stringify(request),
    signal: AbortSignal.timeout(6000),
    redirect: "error",
  });
  if (!response.ok) throw Error("witness_" + response.status);
  const s = await response.json();
  if (quitting || Date.now() - now > 8000) return;
  if (s.release !== running) {
    await demote();
    // Only the scheduled publisher may fetch and build code. Stay fenced while
    // it stages a missed release, even if main advanced again in the meantime.
    if (!/^[0-9a-f]{40}$/.test(s.release)) throw Error("invalid_release");
    if (get("target.json", null) !== s.release) atomic(path("target.json"), s.release);
    const target = verified(base, s.release);
    atomic(path("running.json"), s.release);
    link(path("current"), target);
    log("switch", { from: running, to: s.release });
    process.exit(0);
  }
  if (get("target.json", null) !== null) atomic(path("target.json"), null);
  if (!Number.isSafeInteger(s.tip)) throw Error("journal_not_supported");
  const elected = s.owner === node && s.session === session;
  if (!elected && leader) await demote();
  if (quitting) return;
  if (!leader) await journal.catchUp(s.tip);
  if (quitting) return;
  if (peer && peer !== s.owner) {
    await stop(["peer"]);
    peer = "";
  }
  if (elected) {
    if (epoch !== s.epoch) {
      epoch = s.epoch;
      atomic(path("epoch.json"), epoch);
    }
    if (!leader) {
      lastSync = 0;
      atomic(path("synced.json"), 0);
    }
    leader = true;
    permit(now + 39000);
    if (!s.drain) draining = false;
    if (!draining) {
      await journal.flush();
      if (!quitting) start();
    }
    if (now - since > 45000 && !draining && !(await healthy()) && !(await healthy())) {
      log("health_failed");
      failed = true;
      await demote();
    }
    if (active && !s.drain && now > nextCheck && now - since > 12000) {
      nextCheck = now + 60000;
      void reconcile(c, grant).then(
        (count) => {
          if (count) log("repaired", { count });
        },
        () => log("reconcile_pending"),
      );
    }
    if (s.drain && active && !draining) {
      const pool = await poolStatus(c.server.socket);
      if (!pool.busy.length && !pool.waiting) {
        await stop([...jobs.keys()]);
        active = false;
        peer = "";
        await journal.flush();
        draining = true;
      }
    }
  } else if (!leader) {
    failed = false;
    if (s.owner && s.owner !== node) executor(s.owner);
    if (journal.cursor() === s.tip) {
      epoch = s.epoch;
      atomic(path("epoch.json"), epoch);
      lastSync = Date.now();
      atomic(path("synced.json"), lastSync);
    }
  }
  atomic(path("status.json"), {
    at: Date.now(),
    owner: s.owner,
    node,
    leader,
    epoch,
    term: s.epoch,
    running,
    ready,
    expected: s.release,
    peers: s.peers,
    cursor: journal.cursor(),
    durable: journal.position(),
    lastSync,
    draining,
    failed,
    services: [...jobs.keys()],
  });
}
async function shutdown() {
  if (quitting) return;
  quitting = true;
  if (grant()) await journal.flush().catch(() => {});
  await demote();

  process.exit();
}
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, shutdown);
link(join(home, ".agent-autoloop/app"), app);
link(join(home, ".config/maozai-mcp/current"), app);
permit(0);
setInterval(() => {
  if (leader && !grant()) {
    log("expired");
    void shutdown();
  }
}, 500).unref();
try {
  const { startArchive } = await import(join(ai, "report-archive.mjs"));
  startArchive(join(home, ".config/petwins-feedback-bot/enterprise-bugs/ai.json"));
} catch {
  log("archive_unavailable");
}
log("started", { running });
while (!quitting) {
  try {
    await tick();
  } catch (err) {
    log("tick_error", { reason: err.code ?? err.message?.slice(0, 80), cause: err.cause?.code });
  }
  await sleep(8000);
}
