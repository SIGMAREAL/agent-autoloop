// Only MCP and OAuth requests are carried. No arbitrary URL, forwarded host, or redirect following.
import { OpsBridge } from "../../maozai-ops/edge.mjs";
export class McpBridge extends OpsBridge {}
const deny = (status) => new Response(null, { status, headers: { "cache-control": "no-store" } });
const headers = [
  "content-type",
  "accept",
  "authorization",
  "cookie",
  "origin",
  "mcp-protocol-version",
  "last-event-id",
];
export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const direct = env.MCP_ORIGIN !== undefined || env.ORIGIN_SECRET !== undefined;
    if (url.origin !== env.ORIGIN || (!direct && !env.CONNECTOR)) return deny(404);
    const stub = direct ? null : env.BRIDGE.get(env.BRIDGE.idFromName("mcp"));
    if (req.headers.has("upgrade")) {
      if (
        !direct &&
        url.pathname === "/bridge" &&
        req.headers.get("upgrade") === "websocket" &&
        req.headers.get("authorization") === "Bearer " + env.CONNECTOR
      )
        return stub.fetch(req);
      return deny(403);
    }
    if (
      !["GET", "HEAD", "POST", "OPTIONS"].includes(req.method) ||
      ![
        "/health",
        "/register",
        "/authorize",
        "/finish",
        "/token",
        "/revoke",
        "/mcp",
        "/.well-known/oauth-protected-resource",
        "/.well-known/oauth-protected-resource/mcp",
        "/.well-known/oauth-authorization-server",
      ].includes(url.pathname)
    )
      return deny(404);
    const limit = url.pathname === "/mcp" ? 12 * 1024 * 1024 : 32768;
    if (req.body && (!req.headers.has("content-length") || Number(req.headers.get("content-length")) > limit))
      return deny(413);
    const params = {
      target: url.pathname + url.search,
      method: req.method,
      headers: Object.fromEntries([...req.headers].filter(([key]) => headers.includes(key))),
      body: req.body ? await req.text() : undefined,
    };
    if (direct) {
      try {
        const base = new URL(env.MCP_ORIGIN);
        if (
          base.protocol !== "https:" ||
          base.origin !== env.MCP_ORIGIN ||
          base.origin === url.origin ||
          !/^[a-f0-9]{64}$/.test(env.ORIGIN_SECRET)
        )
          return deny(503);
        const response = await fetch(base.origin + params.target, {
          method: params.method,
          body: params.body,
          headers: { ...params.headers, "x-origin-key": env.ORIGIN_SECRET },
          redirect: "manual",
          signal: AbortSignal.timeout(54000),
        });
        const out = new Headers(response.headers);
        out.delete("x-origin-key");
        return new Response(response.body, { status: response.status, headers: out });
      } catch {
        return deny(503);
      }
    }
    const reply = await stub
      .fetch("https://bridge.internal/request", { method: "POST", body: JSON.stringify(params) })
      .catch(() => deny(503));
    if (!reply.ok) return deny(reply.status);
    const result = await reply.json();
    if (!result.headers) return deny(result.status || 503);
    return new Response([204, 304].includes(result.status) || req.method === "HEAD" ? null : result.body, {
      status: result.status,
      headers: result.headers,
    });
  },
};
