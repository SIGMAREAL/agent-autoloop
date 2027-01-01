import { readFileSync, lstatSync } from "node:fs";
import { randomBytes, timingSafeEqual } from "node:crypto";
import express from "express";
import { mcpAuthRouter, getOAuthProtectedResourceMetadataUrl } from "@modelcontextprotocol/sdk/server/auth/router.js";
import { requireBearerAuth } from "@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { authorization, database, approve } from "./remote-auth.mjs";
import { openTools } from "./mcp.mjs";
import { catalog } from "./remote-catalog.mjs";
import { relay } from "./remote-relay.mjs";
import { workers } from "./remote-socket.mjs";
export { approve };

export function gateway(settings) {
  const { origin, config, subject } = settings;
  const issuerUrl = new URL(origin);
  if (origin !== issuerUrl.origin || issuerUrl.protocol !== "https:" || !/^[0-9a-f]{64}:[0-9a-f]{64}$/.test(subject))
    throw Error("invalid_binding");
  const secret = settings.originSecret;
  if (secret !== undefined && (settings.connectorKey || !/^[a-f0-9]{64}$/.test(secret)))
    throw Error("invalid_origin_secret");
  const resource = new URL("/mcp", origin);
  const db = database(settings.db),
    provider = authorization(db, resource, subject);
  const app = express();
  app.disable("x-powered-by");
  app.use((req, res, next) => {
    if (secret) {
      const key = req.headers["x-origin-key"];
      if (!/^[a-f0-9]{64}$/.test(key) || !timingSafeEqual(Buffer.from(key), Buffer.from(secret)))
        return res.sendStatus(403);
      delete req.headers["x-origin-key"];
    }
    res.set({
      "Cache-Control": "no-store",
      // A no-referrer form can send Origin: null. Only the pairing page posts back to this host.
      "Referrer-Policy": req.path === "/authorize" ? "strict-origin" : "no-referrer",
      "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
      "X-Content-Type-Options": "nosniff",
    });
    if (req.method !== "GET" && req.method !== "POST" && req.method !== "HEAD" && req.method !== "OPTIONS")
      return res.sendStatus(405);
    if (req.headers.origin && ![origin, "https://chatgpt.com"].includes(req.headers.origin)) return res.sendStatus(403);
    next();
  });
  app.get("/health", (_, res) => res.json({ ready: true }));
  app.use((req, res, next) => {
    const route = ["/register", "/authorize", "/finish", "/token", "/revoke", "/mcp"].includes(req.path)
      ? req.path
      : "metadata";
    res.once("finish", () =>
      console.log(
        JSON.stringify({
          at: new Date().toISOString(),
          route,
          status: res.statusCode,
          rpc: ["initialize", "tools/list", "tools/call", "notifications/initialized", "ping"].includes(
            req.body?.method,
          )
            ? req.body.method
            : undefined,
          bytes: res.get("content-length"),
          method: req.method,
          version: /^\d{4}-\d{2}-\d{2}$/.test(req.headers["mcp-protocol-version"])
            ? req.headers["mcp-protocol-version"]
            : undefined,
          id: res.get("X-Request-Id"),
        }),
      ),
    );
    next();
  });
  app.post("/finish", provider.finish);
  app.use(
    mcpAuthRouter({
      provider,
      issuerUrl,
      resourceServerUrl: resource,
      scopesSupported: ["maozai"],
      resourceName: "猫在助手",
    }),
  );
  app.use(
    "/mcp",
    requireBearerAuth({
      verifier: provider,
      expectedResource: resource,
      requiredScopes: ["maozai"],
      resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(resource),
    }),
  );
  const sessions = new Map();
  app.post("/mcp", express.json({ limit: "12mb" }), async (req, res) => {
    const id = randomBytes(32).toString("hex");
    res.set("X-Request-Id", id);
    const { family, subject } = req.auth.extra;
    for (const [key, v] of sessions) if (v.expires < Date.now()) sessions.delete(key);
    const cache = sessions.get(family) ?? { refs: new Map(), evidence: new Map() };
    cache.expires = Date.now() + 15 * 60000;
    sessions.set(family, cache);
    if (Array.isArray(req.body)) return res.sendStatus(400);
    if (
      req.body?.method === "tools/call" &&
      req.body.params?.name === "operate" &&
      Object.keys(req.body.params.arguments || {}).some((k) => !["id", "rev", "op"].includes(k))
    )
      return res.sendStatus(400);
    const session = await openTools(config, null, {
      subject,
      thread:
        typeof req.body?.params?._meta?.["openai/session"] === "string"
          ? req.body.params._meta["openai/session"]
          : null,
      id,
      family,
      cache,
      listing: req.body?.method === "tools/list",
    });
    try {
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      if (req.body?.method === "tools/list") {
        const send = transport.send.bind(transport);
        transport.send = (message, options) => {
          if (message.result?.tools) message.result.tools = catalog(message.result.tools);
          return send(message, options);
        };
      }
      await session.server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } finally {
      await session.close();
    }
  });
  app.all("/mcp", (_, res) => res.set("Allow", "POST").sendStatus(405));
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    res.sendStatus(err?.status === 400 ? 400 : 503);
  });
  return { app, db };
}

if (import.meta.main) {
  process.umask(0o077);
  const [, , path, cmd, pair] = process.argv;
  const st = lstatSync(path);
  if (!st.isFile() || st.mode & 0o077 || st.uid !== process.getuid()) throw Error("private_settings_required");
  const settings = JSON.parse(readFileSync(path, "utf8"));
  if (cmd) {
    const db = database(settings.db);
    if (cmd === "approve") approve(db, pair);
    else if (cmd === "revoke-all") db.exec("DELETE FROM credentials");
    else throw Error("unknown_action");
    db.close();
  } else {
    if (settings.operationKey) {
      const { connectOperations } = await import("../../maozai-ops/service.mjs");
      connectOperations(settings.config, settings.operationKey);
    }
    const { app } = gateway(settings);
    const server = app.listen(settings.port, "127.0.0.1", () => {
      if (settings.socket) workers(settings.socket, settings.configs, openTools);
    });
    server.requestTimeout = 60000;
    if (settings.connectorKey) {
      const { connector } = await import("../../maozai-ops/connector.mjs");
      connector(settings.origin, { key: settings.connectorKey }, relay(settings.port), 15 * 1024 * 1024);
    }
  }
}
