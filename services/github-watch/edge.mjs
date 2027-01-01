import { change } from "./bug-change.mjs";
// Only signed, bounded, scope-checked metadata is allowed into durable storage.
const reply = (status) => new Response(null, { status, headers: { "Cache-Control": "no-store" } });
const delivery = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const events = new Set([
  "repository",
  "push",
  "pull_request",
  "pull_request_review",
  "pull_request_review_comment",
  "issue_comment",
]);
const sha = (v) => (/^[a-f0-9]{40}$/.test(v) ? v : undefined);
function metadata(body, kind, id, org) {
  const r = body?.repository;
  if (!r || !Number.isSafeInteger(r.id) || !events.has(kind)) return;
  const repo = r.full_name;
  if (typeof repo !== "string" || !/^[\w-]+\/[a-zA-Z0-9_.-]{1,100}$/.test(repo)) return;
  if (kind === "issue_comment" && !body.issue?.pull_request) return;
  const number = body.pull_request?.number ?? body.issue?.number;
  if (kind.startsWith("pull_request") || kind === "issue_comment") {
    if (!Number.isSafeInteger(number) || number < 1) return;
  }
  const action =
    kind === "push"
      ? "updated"
      : kind === "pull_request" && body.action === "closed" && body.pull_request?.merged
        ? "merged"
        : body.action;
  if (!/^[a-z_]{1,24}$/.test(action) || typeof action !== "string") return;
  return {
    id,
    org,
    repo,
    repositoryId: r.id,
    type: "watch." + kind + "." + action,
    number,
    sha: sha(body.after ?? body.pull_request?.head?.sha),
  };
}
async function signed(req, secret, raw) {
  const signature = req.headers.get("X-Hub-Signature-256");
  if (!secret || !/^sha256=[0-9a-f]{64}$/.test(signature ?? "")) return false;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
  return crypto.subtle.verify(
    "HMAC",
    key,
    Uint8Array.from(signature.slice(7).match(/../g), (s) => parseInt(s, 16)),
    raw,
  );
}
function push(box, item) {
  return box.fetch(new Request("https://internal/push", { method: "POST", body: JSON.stringify(item) }));
}
export default {
  async fetch(req, env) {
    const { pathname, search } = new URL(req.url);
    if (search) return reply(404);
    const box = () => env.INBOX.get(env.INBOX.idFromName("inbox"));
    if (pathname === "/stream" && req.method === "GET" && req.headers.get("Upgrade")?.toLowerCase() === "websocket") {
      if (!env.STREAM_KEY || req.headers.get("Authorization") !== "Bearer " + env.STREAM_KEY) return reply(401);
      return box().fetch(req);
    }
    if (req.method !== "POST") return reply(404);
    const scope = /^\/events\/([1-9]\d{0,15})$/.exec(pathname)?.[1];
    const personal = scope && JSON.parse(env.PERSONAL_HOOKS || "{}")?.[scope];
    const supplement = scope && JSON.parse(env.BUG_REPOSITORIES || "{}")?.[scope];
    const hook = personal || supplement;
    if (pathname !== "/events" && !hook) return reply(404);
    const size = Number(req.headers.get("Content-Length") || 0);
    if (size > 25 * 1024 * 1024) return reply(413);
    if (!req.headers.get("content-type")?.startsWith("application/json")) return reply(415);
    const id = req.headers.get("X-GitHub-Delivery") ?? "";
    if (!delivery.test(id)) return reply(400);
    if (!req.headers.has("X-Hub-Signature-256")) return reply(401);
    const raw = await req.arrayBuffer();
    if (!(await signed(req, hook ? hook.key : env.SIGNING_KEY, raw))) return reply(401);
    let body;
    try {
      body = JSON.parse(new TextDecoder().decode(raw));
    } catch {
      return reply(400);
    }
    const kind = req.headers.get("X-GitHub-Event");
    if (hook) {
      const r = body?.repository;
      if (
        r?.id !== Number(scope) ||
        !Number.isSafeInteger(hook.owner) ||
        r.owner?.id !== hook.owner ||
        r.full_name !== hook.repo
      )
        return reply(403);
      const base = supplement?.repo === hook.repo && supplement?.owner === hook.owner ? supplement.base : hook.bugBase;
      const bug = base ? change(body, kind, base) : undefined;
      if (personal && kind === "pull_request" && body.action === "opened") {
        const item = metadata(body, kind, id);
        if (!item) return reply(400);
        return push(box(), { ...item, owner: hook.owner, bug });
      }
      if (!bug) return reply(204);
      return push(box(), {
        id,
        owner: hook.owner,
        repo: hook.repo,
        repositoryId: r.id,
        type: "watch.bug.changed",
        bug,
      });
    }
    const org = Number(env.ORG_ID);
    if (kind === "ping" && org && Number.isSafeInteger(body?.hook_id)) {
      const ping = { id, org, type: "watch.ping" };
      return push(box(), ping);
    }
    if (
      !org ||
      body?.organization?.id !== org ||
      body?.repository?.owner?.id !== org ||
      body?.repository?.full_name?.split("/")[0]?.toLowerCase() !== env.ORG_LOGIN?.toLowerCase()
    )
      return reply(403);
    const item = metadata(body, kind, id, org);
    if (!item) return reply(204);
    return push(box(), item);
  },
};
export class Inbox {
  constructor(state) {
    this.state = state;
  }
  async fetch(req) {
    if (req.headers.get("Upgrade")?.toLowerCase() === "websocket") {
      const [client, server] = Object.values(new WebSocketPair());
      for (const ws of this.state.getWebSockets()) ws.close(1000, "reconnect");
      this.state.acceptWebSocket(server);
      return new Response(null, { status: 101, webSocket: client });
    }
    const item = await req.json();
    await this.state.storage.put(item.id, item);
    for (const ws of this.state.getWebSockets()) if (ws.readyState === 1) ws.send("wake");
    return reply(202);
  }
  async webSocketMessage(ws, message) {
    if (typeof message !== "string") return;
    if (message.startsWith("ack:") && delivery.test(message.slice(4))) {
      await this.state.storage.delete(message.slice(4));
      ws.send("wake");
    } else if (message === "next") {
      const pending = await this.state.storage.list({ limit: 1 });
      ws.send(JSON.stringify(pending.values().next().value ?? null));
    }
  }
}
