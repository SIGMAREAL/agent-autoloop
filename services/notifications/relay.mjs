import { jobRight } from "../../platforms/core/rbac.mjs";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { createServer } from "node:http";
import { chmodSync, lstatSync } from "node:fs";
import { dirname } from "node:path";
import { once } from "node:events";
import { deliver } from "./index.mjs";
import { output } from "../../platforms/core/policy.mjs";

const main = "wechat_work";
const review = "wechat_work_morph_review";
const allowed = {
  creation_started: ["ops", "review"],
  mail_reply_review_required: ["ops"],
  daily: ["ops"],
  weekly: ["ops"],
};
const fields = new Set(["id", "channel", "type", "title", "message", "url", "subtitle", "metrics", "destinationKey"]);
function key(channel, target) {
  return (
    channel +
    ":" +
    createHash("sha256")
      .update(channel + "\0" + target.trim())
      .digest("hex")
  );
}
export function destinationKey(config) {
  return key(main, config.destinations.ops);
}
async function validate(config) {
  jobRight(config.authority, "wecom", "notify");
  const port = await output(config);
  const { ops, review } = config.destinations;
  if (
    !port.post ||
    config.grants.length !== 1 ||
    !ops ||
    !review ||
    ops === review ||
    !config.adminOrigin.startsWith("https://") ||
    new URL(config.adminOrigin).origin !== config.adminOrigin
  )
    throw Error("invalid_delivery_config");
  for (const id of [ops, review]) port.validateTarget(id);
  for (const [type, list] of Object.entries(allowed)) {
    const routes = config.routes[type];
    if (!Array.isArray(routes) || routes.length !== list.length || list.some((id) => !routes.includes(id)))
      throw Error("invalid_subscription");
  }
}
function destination(config, event) {
  if (
    !event ||
    typeof event.id !== "string" ||
    !/^[\w-]{1,128}$/.test(event.id) ||
    Object.keys(event).some((k) => !fields.has(k)) ||
    typeof event.type !== "string" ||
    !Object.hasOwn(allowed, event.type)
  )
    return;
  const id = event.channel === main ? "ops" : event.channel === review ? "review" : null;
  if (!allowed[event.type].includes(id)) return;
  const report = ["daily", "weekly"].includes(event.type);
  if (report) {
    if (
      event.destinationKey !== destinationKey(config) ||
      typeof event.subtitle !== "string" ||
      !event.subtitle.trim() ||
      !event.metrics
    )
      return;
  } else if (event.metrics !== undefined || event.destinationKey !== undefined || event.subtitle !== undefined) return;
  return id;
}

function respond(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", Connection: "close" });
  res.end(JSON.stringify(data ?? { status: status === 409 ? "unconfirmed" : "not_delivered" }));
}

export async function listen(config, socket, filename, send = fetch) {
  await validate(config);
  const dir = lstatSync(dirname(socket));
  if (!dir.isDirectory() || dir.uid !== process.getuid() || dir.mode & 0o077) throw Error("private_directory_required");
  const db = new DatabaseSync(filename);
  db.exec(
    "PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS receipts (id TEXT, channel TEXT, kind TEXT, status TEXT, created INTEGER, PRIMARY KEY(id,channel,kind))",
  );
  const status = db.prepare("SELECT status FROM receipts WHERE id=? AND channel=? AND kind=?");
  const claim = db.prepare("INSERT OR IGNORE INTO receipts VALUES (?,?,?,'pending',unixepoch())");
  const confirm = db.prepare("UPDATE receipts SET status='delivered' WHERE id=? AND channel=? AND kind=?");
  const release = db.prepare("DELETE FROM receipts WHERE id=? AND channel=? AND kind=? AND status='pending'");
  const server = createServer({ requestTimeout: 12000, headersTimeout: 8000 }, async (req, res) => {
    if (req.method === "GET" && req.url === "/v1/readiness")
      return respond(res, 200, {
        ops: destinationKey(config),
        review: key(review, config.destinations.review),
        adminOrigin: config.adminOrigin,
      });
    if (req.method !== "POST" || req.url !== "/v1/notifications") return respond(res, 404);
    if (req.headers["content-type"] !== "application/json") return respond(res, 415);
    let event;
    try {
      const buffers = [];
      let size = 0;
      for await (const chunk of req) {
        if ((size += chunk.length) > 65536) return respond(res, 413);
        buffers.push(chunk);
      }
      event = JSON.parse(Buffer.concat(buffers).toString("utf8"));
    } catch {
      return respond(res, 400);
    }
    const id = destination(config, event);
    if (!id) return respond(res, 400);
    const args = [event.id, event.channel, event.type];
    const ack = { status: "delivered", id: event.id, channel: event.channel };
    try {
      const existing = status.get(...args);
      if (existing) return existing.status === "delivered" ? respond(res, 200, ack) : respond(res, 409);
      // Claim at the last possible moment. Invalid views have not reached the network.
      let claimed = false;
      try {
        await deliver(config, event, id, (target, options) => {
          jobRight(config.authority, "wecom", "notify");
          if (!claim.run(...args).changes) throw Error("in_progress");
          claimed = true;
          return send(target, options);
        });
      } catch (error) {
        if (!claimed) return respond(res, status.get(...args) ? 409 : 400);
        if (!error.rejected) return respond(res, 409);
        release.run(...args);
        return respond(res, 502);
      }
      if (!claimed || confirm.run(...args).changes !== 1) return respond(res, 503);
      return respond(res, 200, ack);
    } catch {
      return respond(res, 503);
    }
  });
  server.maxConnections = 32;
  try {
    server.listen(socket);
    await once(server, "listening");
    chmodSync(socket, 0o600);
  } catch (e) {
    server.close();
    db.close();
    throw e;
  }
  return {
    async close() {
      await new Promise((resolve) => server.close(resolve));
      db.close();
    },
  };
}
