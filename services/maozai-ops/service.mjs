import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { readFileSync, mkdirSync } from "node:fs";
import { pathToFileURL } from "node:url";
import WebSocket from "ws";
import { authorize, deny, deviceLogin, hash, members, token } from "./access.mjs";
import { openConfirmation } from "./confirmation.mjs";
import { editPlan, liveData } from "./data.mjs";
import { origin, loadPlan, savePlan } from "../feishu-feedback/ai/view-link.mjs";

const read = (path) => JSON.parse(readFileSync(path, "utf8"));
export function sessions(dir) {
  const db = new DatabaseSync(join(dir, "sessions.sqlite"));
  db.exec("CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user TEXT NOT NULL, expires INTEGER NOT NULL)");
  return {
    issue(user) {
      db.prepare("DELETE FROM sessions WHERE expires<=?").run(Date.now());
      const secret = token();
      db.prepare("INSERT INTO sessions VALUES(?,?,?)").run(
        hash(secret),
        JSON.stringify({ open_id: user.open_id, tenant_key: user.tenant_key }),
        Date.now() + 30 * 86400000,
      );
      return secret;
    },
    find(secret) {
      const row =
        secret && db.prepare("SELECT user FROM sessions WHERE token=? AND expires>?").get(hash(secret), Date.now());
      return row ? JSON.parse(row.user) : null;
    },
    revoke(secret) {
      if (secret) db.prepare("DELETE FROM sessions WHERE token=?").run(hash(secret));
    },
    close() {
      db.close();
    },
  };
}
export function configFrom(dir, pages = {}) {
  const relay = read(join(dir, "enterprise.json"));
  const ai = read(join(dir, "enterprise-ops-ai.json"));
  const { appId, appSecret, chatIds, mentionGroups, memberDirect } = relay;
  const chats = [...chatIds, ...mentionGroups.groups.map((g) => g.chatId)];
  if (!chats.includes(ai.operationsDetailChatId) || !memberDirect.tenantKey) throw Error("invalid_enterprise");
  const bugs = pages.confirmations ? read(pages.confirmations) : undefined;
  const project = pages.notifications ? read(pages.notifications) : undefined;
  const pageChats = [bugs?.bugGovernance.target, project?.chatId].filter(Boolean);
  if (bugs && bugs.bugGovernance.tenantApp !== appId) throw Error("unexpected_form_tenant");
  return {
    bugs,
    pageChats,
    appId,
    appSecret,
    chats,
    tenant: memberDirect.tenantKey,
    detail: ai.operationsDetailChatId,
    ai,
  };
}
export function service(c, store, { login = deviceLogin(c), member = members(c), query = liveData } = {}) {
  const auth = sessions(store);
  let inFlight = 0;
  return async ({ op, id, session, pending, edits }) => {
    if (op === "logout") {
      auth.revoke(session);
      return { status: 200 };
    }
    let plan;
    try {
      plan = loadPlan(store, id);
    } catch {
      deny(404);
    }
    const document = plan.source === "document",
      confirmation = plan.source === "confirmation";
    const policy = document || confirmation ? { ...c, chats: [...c.chats, ...(c.pageChats || [])] } : c;
    if (op === "start") {
      const { handle, ...data } = await login.start();
      return { status: 200, pending: handle, data };
    }
    if (op === "poll") {
      const user = await login.poll(pending);
      if (!user) return { status: 202 };
      await authorize(user, plan, policy, member);
      auth.revoke(session);
      return { status: 200, session: auth.issue(user) };
    }
    const user = auth.find(session);
    if (!user) deny(401);
    if (inFlight >= 6) deny(429);
    inFlight++;
    try {
      await authorize(user, plan, policy, member);
      if (confirmation) return openConfirmation(c.bugs, plan, user.open_id, op, edits);
      if (document) {
        if (op !== "view" || (edits && Object.keys(edits).length)) deny(400);
        return { status: 200, data: { title: plan.title, surface: plan.surface, document: true } };
      }
      let effective;
      try {
        effective = editPlan(plan, edits);
      } catch {
        deny(400);
      }
      if (op === "save") return { status: 200, data: { id: savePlan(store, effective) } };
      if (op !== "view") deny(400);
      return { status: 200, data: await query(c.ai, effective, AbortSignal.timeout(42000)) };
    } finally {
      inFlight--;
    }
  };
}
export function connect(cfg) {
  const c = configFrom(cfg.configDir, cfg.pages);
  if (!/^[a-f0-9]{64}$/.test(cfg.key)) throw Error("bad_connector_config");
  mkdirSync(cfg.store, { recursive: true, mode: 0o700 });
  const run = service(c, cfg.store);
  let delay = 1000;
  function start() {
    const ws = new WebSocket(origin.replace("https:", "wss:") + "/bridge", {
      headers: { Authorization: "Bearer " + cfg.key },
      handshakeTimeout: 16000,
      maxPayload: 16384,
    });
    let heartbeat,
      last = Date.now();
    ws.on("error", () => console.error("connector network error"));
    ws.on("open", () => {
      console.log("connected", new Date().toISOString());
      delay = 1000;
      heartbeat = setInterval(() => {
        if (Date.now() - last > 80000) ws.terminate();
        else if (ws.readyState === 1) ws.send("ping");
      }, 25000);
    });
    ws.on("message", async (raw) => {
      last = Date.now();
      if (String(raw) === "pong") return;
      const { id, body } = JSON.parse(String(raw));
      let response;
      try {
        response = await run(body);
      } catch (e) {
        response = { status: e.status || 503 };
        if (!e.status) console.error("view query unavailable", new Date().toISOString());
      }
      const payload = JSON.stringify({ id, response });
      if (ws.readyState === 1)
        ws.send(Buffer.byteLength(payload) > 8000000 ? JSON.stringify({ id, response: { status: 413 } }) : payload);
    });
    ws.on("close", (code) => {
      console.log("disconnected", code);
      clearInterval(heartbeat);
      setTimeout(start, delay);
      delay = Math.min(30000, delay * 2);
    });
  }
  start();
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.umask(0o077);
  connect(read(process.argv[2]));
}
