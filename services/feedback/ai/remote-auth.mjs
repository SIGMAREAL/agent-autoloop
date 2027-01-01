// Only an operator at the service host can bind a browser to the configured principal.
// No account, tenant, local file or tool scope is selected by the model.
import { randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { hash } from "../../../platforms/core/rbac.mjs";
import {
  InvalidClientMetadataError,
  InvalidGrantError,
  InvalidTokenError,
  InvalidScopeError,
} from "@modelcontextprotocol/sdk/server/auth/errors.js";

const secret = () => randomBytes(32).toString("hex");
const now = () => Math.floor(Date.now() / 1000);
const scope = "maozai";
const callback = /^https:\/\/chatgpt\.com\/(?:connector\/oauth\/[a-zA-Z0-9_-]+|connector_platform_oauth_redirect)$/;
export function database(path) {
  const db = new DatabaseSync(path);
  db.exec(
    "PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS credentials(kind TEXT,key TEXT PRIMARY KEY,client TEXT,data TEXT,expires INTEGER,approved INTEGER DEFAULT 0)",
  );
  return db;
}
export function approve(db, pair) {
  if (
    !/^[a-f0-9]{32}$/.test(pair) ||
    !db
      .prepare(
        "UPDATE credentials SET approved=1 WHERE kind='pair' AND json_extract(data,'$.pair')=? AND expires>unixepoch() AND approved=0",
      )
      .run(pair).changes
  )
    throw Error("invalid_or_expired_pair");
}
export function authorization(db, resource, subject) {
  const put = (kind, key, client, data, seconds) => {
    db.prepare("DELETE FROM credentials WHERE expires<=unixepoch()").run();
    db.prepare("INSERT INTO credentials(kind,key,client,data,expires) VALUES(?,?,?,?,?)").run(
      kind,
      hash(key),
      client,
      JSON.stringify(data),
      now() + seconds,
    );
  };
  const get = (kind, key, client, consume = false) => {
    const row = db
      .prepare(
        (consume ? "DELETE FROM" : "SELECT * FROM") +
          " credentials WHERE kind=? AND key=? AND client=? AND expires>unixepoch()" +
          (consume ? " RETURNING *" : ""),
      )
      .get(kind, hash(key), client);
    if (!row) throw new InvalidGrantError();
    const data = JSON.parse(row.data);
    if (kind !== "client" && (data.subject !== subject || data.target !== resource.href)) throw new InvalidGrantError();
    return data;
  };
  const validate = (scopes, url) => {
    if (scopes?.some((s) => s !== scope) || (url && url.href !== resource.href)) throw new InvalidScopeError();
  };
  const issue = (client, family = secret()) => {
    const access_token = secret(),
      refresh_token = secret();
    const data = { family, subject, target: resource.href };
    put("access", access_token, client, data, 3600);
    put("refresh", refresh_token, client, data, 30 * 86400);
    return { token_type: "Bearer", scope, expires_in: 3600, access_token, refresh_token };
  };
  return {
    clientsStore: {
      registerClient(c) {
        if (
          !c.redirect_uris?.length ||
          !c.redirect_uris.every((v) => callback.test(v)) ||
          !["none", "client_secret_post", undefined].includes(c.token_endpoint_auth_method)
        )
          throw new InvalidClientMetadataError();
        put("client", c.client_id, c.client_id, c, 365 * 86400);
        return c;
      },
      getClient(id) {
        try {
          return get("client", id, id);
        } catch {
          return undefined;
        }
      },
    },
    authorize(client, p, res) {
      validate(p.scopes, p.resource);
      if (!p.state || !callback.test(p.redirectUri) || !/^[A-Za-z0-9_-]{43}$/.test(p.codeChallenge))
        throw new InvalidGrantError();
      const cookie = secret(),
        pair = secret().slice(0, 32);
      put(
        "pair",
        cookie,
        client.client_id,
        { subject, target: resource.href, pair, state: p.state, redirect: p.redirectUri, challenge: p.codeChallenge },
        300,
      );
      res.cookie("__Host-maozai", cookie, { secure: true, httpOnly: true, sameSite: "lax", path: "/", maxAge: 300000 });
      res
        .type("html")
        .send(
          `<!doctype html><meta charset="utf-8"><title>猫在 · 连接 ChatGPT</title><h2>连接猫在助手</h2><p>授权 ChatGPT 使用本人权限内的猫在业务工具，包括读取私有数据和执行写入。只批准自己发起的连接。</p><p>在服务主机核对并批准以下配对编号，五分钟内有效。</p><code>${pair}</code><form action="/finish" method="post"><button>已核对，同意并返回 ChatGPT</button></form>`,
        );
    },
    finish(req, res) {
      const cookie = req.headers.cookie?.match(/(?:^|; *)__Host-maozai=([a-f0-9]{64})(?:;|$)/)?.[1];
      if (!cookie || req.headers.origin !== resource.origin) return res.sendStatus(403);
      const row = db
        .prepare(
          "DELETE FROM credentials WHERE key=? AND kind='pair' AND approved=1 AND expires>unixepoch() RETURNING *",
        )
        .get(hash(cookie));
      if (!row) return res.status(403).send("尚未批准或已过期，请返回重试。");
      const data = JSON.parse(row.data);
      if (data.subject !== subject || data.target !== resource.href) return res.sendStatus(403);
      const code = secret();
      put("code", code, row.client, data, 90);
      const url = new URL(data.redirect);
      url.searchParams.set("code", code);
      url.searchParams.set("state", data.state);
      res.redirect(303, url.href);
    },
    challengeForAuthorizationCode(c, code) {
      return get("code", code, c.client_id).challenge;
    },
    exchangeAuthorizationCode(c, code, _, redirect, url) {
      validate([], url);
      const data = get("code", code, c.client_id, true);
      if (redirect !== data.redirect) throw new InvalidGrantError();
      return issue(c.client_id);
    },
    exchangeRefreshToken(c, token, scopes, url) {
      validate(scopes, url);
      const data = get("refresh", token, c.client_id, true);
      return issue(c.client_id, data.family);
    },
    verifyAccessToken(token) {
      const row = db
        .prepare("SELECT client,expires FROM credentials WHERE key=? AND kind='access' AND expires>unixepoch()")
        .get(hash(token));
      if (!row) throw new InvalidTokenError();
      const data = get("access", token, row.client);
      return {
        token,
        clientId: row.client,
        scopes: [scope],
        resource,
        expiresAt: row.expires,
        extra: { subject, family: data.family },
      };
    },
    revokeToken(c, { token }) {
      db.prepare(
        "DELETE FROM credentials WHERE client=? AND json_extract(data,'$.family')=(SELECT json_extract(data,'$.family') FROM credentials WHERE key=? AND kind IN ('access','refresh'))",
      ).run(c.client_id, hash(token));
    },
  };
}
