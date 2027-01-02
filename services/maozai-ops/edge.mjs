import { upload, listMedia, mediaResponse } from "./report-media.mjs";
// The edge only relays bounded same-origin requests. Queries and Feishu credentials stay on the bot host.
const origin = "https://maozai-ops.zhuyuxiang2xpi.workers.dev";
const deny = (status) => new Response(null, { status, headers: { "Cache-Control": "no-store" } });
const safe = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self'; connect-src 'self'; img-src 'self' data: https://github.com https://user-images.githubusercontent.com https://private-user-images.githubusercontent.com; media-src 'self'; frame-src https://www.youtube-nocookie.com https://player.vimeo.com https://player.bilibili.com; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
};
export default { fetch: (req, env) => serve(req, env) };
async function serve(req, env, inspection = false) {
  const url = new URL(req.url),
    path = url.pathname;
  if (url.origin !== origin || url.search) return deny(404);
  if (
    req.method === "GET" &&
    (/^\/v\/[a-f0-9]{64}$/.test(path) ||
      ["/components", "/app.js", "/app.css"].includes(path) ||
      /^\/chunks\/[\w-]+\.js$/.test(path))
  ) {
    const asset = await env.ASSETS.fetch(
      new URL(path.startsWith("/v/") || path === "/components" ? "/" : path, origin),
    );
    const headers = new Headers(asset.headers);
    for (const [k, v] of Object.entries(safe)) headers.set(k, v);
    return new Response(asset.body, { status: asset.status, headers });
  }
  if (req.method === "PUT" && path.startsWith("/archive/")) return upload(req, env);
  const media = /^\/media\/([a-f0-9]{64})\/([a-f0-9]{64})$/.exec(path);
  if (media && req.method === "GET") {
    const check = await serve(
      new Request(origin + "/api", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: origin,
          Cookie: req.headers.get("cookie") || "",
          "Content-Length": String(JSON.stringify({ op: "view", id: media[1] }).length),
        },
        body: JSON.stringify({ op: "view", id: media[1] }),
      }),
      env,
      true,
    );
    if (!check.ok) return deny(check.status);
    const proof = await check.json();
    return mediaResponse(req, env.REPORTS, proof.evidenceId, media[2]);
  }
  const channel = (name) => env.BRIDGE.get(env.BRIDGE.idFromName(name));
  if (
    path === "/bridge" &&
    req.headers.get("Upgrade") === "websocket" &&
    env.OPERATION_CONNECTOR &&
    req.headers.get("Authorization") === "Bearer " + env.OPERATION_CONNECTOR
  )
    return channel("operation").fetch(req);
  if (
    path === "/bridge" &&
    req.headers.get("Upgrade") === "websocket" &&
    env.CONNECTOR &&
    req.headers.get("Authorization") === "Bearer " + env.CONNECTOR
  )
    return channel("ops").fetch(req);
  if (
    path !== "/api" ||
    req.method !== "POST" ||
    req.headers.get("Origin") !== origin ||
    req.headers.get("content-type") !== "application/json"
  )
    return deny(404);
  const size = Number(req.headers.get("content-length"));
  if (!size || size > 4096) return deny(413);
  const body = await req.json().catch(() => null);
  if (
    !body ||
    !["view", "rate", "answer", "save", "start", "poll", "logout", "exchange", "pair", "pair_poll"].includes(body.op) ||
    typeof body.id !== "string" ||
    !/^[a-f0-9]{64}$/.test(body.id)
  )
    return deny(400);
  const cookie = (name) =>
    req.headers
      .get("cookie")
      ?.split(/; */)
      .find((t) => t.startsWith("__Host-" + name + "="))
      ?.split("=")[1];
  const operationKey = "operation-" + body.id;
  const pairKey = "dot-pair-" + body.id;
  const send = async (name, payload) => {
    const result = await channel(name)
      .fetch("https://bridge.internal/request", {
        method: "POST",
        body: JSON.stringify(payload),
      })
      .catch(() => deny(503));
    return result.ok ? await result.json() : { status: result.status };
  };
  // Resolve by ID without disclosing a session or ever resending a mutation to another host.
  let scoped = Boolean(
    cookie(operationKey) || body.operation === true || ["exchange", "pair", "pair_poll"].includes(body.op),
  );
  if (!scoped && env.OPERATION_CONNECTOR && ["view", "rate", "answer", "logout"].includes(body.op)) {
    const resolved = await send("operation", { op: "locate", id: body.id });
    scoped = resolved.status === 200;
  }
  const payload = {
    op: body.op,
    id: body.id,
    edits: body.edits,
    session: scoped ? undefined : cookie("session"),
    operationSession: cookie(operationKey),
    device: scoped ? cookie("dot") : undefined,
    pair: scoped ? cookie(pairKey) : undefined,
    pending: scoped ? undefined : cookie("pending"),
  };
  const { data, status, session, pending, operationSession, pair, device } = await send(
    scoped ? "operation" : "ops",
    payload,
  );
  if (inspection === true)
    return status === 200 && data?.evidenceId
      ? Response.json({ evidenceId: data.evidenceId })
      : deny(status === 200 ? 404 : status);
  if (status === 200 && data?.evidenceId) {
    try {
      data.attachments = await listMedia(env.REPORTS, data.evidenceId, body.id);
    } catch {
      data.mediaPending = true;
    }
    delete data.evidenceId;
  }
  const headers = new Headers({ ...safe, "Content-Type": "application/json" });
  const set = (key, value, age) =>
    headers.append(
      "Set-Cookie",
      "__Host-" + key + "=" + value + "; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=" + age,
    );
  if (scoped && operationSession) set(operationKey, operationSession, 1800);
  if (scoped) {
    headers.set("X-Maozai-Operation", "1");
    if (pair) set(pairKey, pair, 300);
    if (device || body.op === "logout") {
      set("dot", device || "", device ? 2592000 : 0);
      set(pairKey, "", 0);
    }
  }
  if (body.op === "logout") set(operationKey, "", 0);
  if (!scoped && pending) set("pending", pending, 600);
  if (!scoped && (session || body.op === "logout")) {
    set("session", session || "", session ? 2592000 : 0);
    set("pending", "", 0);
  }
  return new Response(JSON.stringify(data ?? {}), { status, headers });
}
export class OpsBridge {
  constructor(state) {
    this.state = state;
    this.pending = new Map();
  }
  async fetch(req) {
    if (req.headers.get("Upgrade") === "websocket") {
      const [client, server] = Object.values(new WebSocketPair());
      for (const old of this.state.getWebSockets()) old.close(1000, "reconnect");
      this.state.acceptWebSocket(server);
      return new Response(null, { status: 101, webSocket: client });
    }
    const socket = this.state.getWebSockets().find((ws) => ws.readyState === 1);
    if (!socket) return deny(503);
    if (this.pending.size >= 32) return deny(429);
    const id = crypto.randomUUID(),
      body = await req.json();
    return new Promise((resolve) => {
      const done = (res) => {
        clearTimeout(timer);
        this.pending.delete(id);
        resolve(res);
      };
      const timer = setTimeout(() => done(deny(504)), 55000);
      this.pending.set(id, done);
      try {
        socket.send(JSON.stringify({ id, body }));
      } catch {
        done(deny(503));
      }
    });
  }
  webSocketMessage(ws, raw) {
    if (raw === "ping") {
      ws.send("pong");
      return;
    }
    const result = JSON.parse(raw);
    this.pending.get(result.id)?.(Response.json(result.response));
  }
  webSocketError(ws) {
    ws.close(1011, "connection lost");
  }
}
