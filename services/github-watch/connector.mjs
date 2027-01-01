// Only a hub receipt removes a delivery. The local policy controls which job can use this source.
import { readFileSync, statSync } from "node:fs";
import { Agent } from "node:https";
import WebSocket from "ws";
import { jobFile } from "../../platforms/core/rbac.mjs";

export function asEvent(item, catalog, personal) {
  const { org, repo, id, type, repositoryId, number, sha } = item;
  if (
    type === "watch.ping" &&
    org === catalog.id &&
    Number.isSafeInteger(org) &&
    typeof id === "string" &&
    /^[0-9a-f-]{36}$/i.test(id)
  )
    return { id: "watch:" + id, type, subject: "org:" + org, summary: "GitHub 组织连接检查" };
  if (
    !Number.isSafeInteger(repositoryId) ||
    repositoryId < 1 ||
    typeof repo !== "string" ||
    !/^[\w-]+\/[a-zA-Z0-9_.-]{1,100}$/.test(repo) ||
    typeof type !== "string" ||
    !/^watch\.(repository|push|pull_request|pull_request_review|pull_request_review_comment|issue_comment)\.[a-z_]{1,24}$/.test(
      type,
    ) ||
    typeof id !== "string" ||
    !/^[0-9a-f-]{36}$/i.test(id) ||
    (number !== undefined && (!Number.isSafeInteger(number) || number < 1)) ||
    (sha !== undefined && (typeof sha !== "string" || !/^[a-f0-9]{40}$/.test(sha)))
  )
    throw Error("bad_event");
  const scoped = item.owner !== undefined;
  if (scoped) {
    const allowed = personal?.[repositoryId];
    if (
      org !== undefined ||
      !Number.isSafeInteger(item.owner) ||
      allowed?.owner !== item.owner ||
      allowed.repo !== repo ||
      type !== "watch.pull_request.opened" ||
      !number
    )
      throw Error("bad_event");
  } else if (
    !Number.isSafeInteger(org) ||
    org !== catalog.id ||
    repo.split("/")[0].toLowerCase() !== catalog.organization.toLowerCase()
  )
    throw Error("bad_event");
  return {
    id: scoped ? "watch:pr:" + repositoryId + ":" + number : "watch:" + id,
    type,
    subject: "repo:" + repositoryId + (number ? "#" + number : ""),
    summary: repo + (number ? " #" + number : ""),
    detail: JSON.stringify({ repositoryId, repo, number, sha }),
    link:
      "https://github.com/" + repo + (number ? "/pull/" + number : sha && !/^0+$/.test(sha) ? "/commit/" + sha : ""),
  };
}
function read(file) {
  if (statSync(file).mode & 0o077) throw Error("private_file_required");
  return JSON.parse(readFileSync(file, "utf8"));
}
export async function accept(config, item, send = fetch, persist = globalThis.autoloopPersist) {
  if (
    !config.enabled ||
    !config.catalog ||
    !config.sourceKey ||
    !/^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d+\/?$/.test(config.hubUrl)
  )
    throw Error("invalid_target");
  const event = asEvent(item, config.catalog, config.personal);
  const res = await send(new URL("/v1/events", config.hubUrl), {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + config.sourceKey },
    redirect: "error",
    signal: AbortSignal.timeout(15000),
    body: JSON.stringify(event),
  });
  if (!res.ok) throw Error("hub_failed");
  const ack = await res.json();
  if (
    !Number.isSafeInteger(ack?.event) ||
    ack.event <= 0 ||
    typeof ack.duplicate !== "boolean" ||
    !Array.isArray(ack.routed)
  )
    throw Error("missing_receipt");
  await persist?.();
  return ack.event;
}
export function bugTarget(item, personal) {
  const target = personal?.[item.repositoryId];
  if (
    !target?.bugConfig ||
    target.repo !== item.repo ||
    target.owner !== item.owner ||
    !Number.isSafeInteger(item.repositoryId) ||
    !Number.isSafeInteger(item.owner) ||
    !/^[0-9a-f-]{36}$/i.test(item.id) ||
    item.org !== undefined
  )
    throw Error("invalid_bug_scope");
  return target.bugConfig;
}
export function listen(file) {
  const { url, secret, config } = read(file);
  const agent = process.env.NODE_USE_ENV_PROXY === "1" ? new Agent({ proxyEnv: process.env }) : undefined;
  if (!/^wss:\/\/[a-zA-Z0-9.-]+\/stream$/.test(url) || !/^[0-9a-f]{64}$/.test(secret)) throw Error("invalid_stream");
  let delay = 1000;
  function start() {
    const ws = new WebSocket(url, {
      agent,
      headers: { Authorization: "Bearer " + secret },
      handshakeTimeout: 15000,
      maxPayload: 2048,
    });
    let reading = false,
      wake = false,
      timer,
      last = Date.now();
    const next = () => {
      if (ws.readyState !== 1) return;
      if (reading) {
        wake = true;
        return;
      }
      reading = true;
      wake = false;
      ws.send("next");
    };
    ws.on("error", () => console.error("stream_unavailable"));
    ws.on("open", () => {
      console.log("connected", new Date().toISOString());
      next();
      timer = setInterval(() => {
        if (Date.now() - last > 70000) ws.terminate();
        else next();
      }, 25000);
    });
    ws.on("message", async (bytes) => {
      last = Date.now();
      if (String(bytes) === "wake") {
        next();
        return;
      }
      try {
        const item = JSON.parse(String(bytes));
        if (item) {
          jobFile(config, "pr", "pulls");
          const { personal } = read(file);
          if (item.type !== "watch.bug.changed") {
            const receipt = await accept({ ...read(config), personal }, item);
            console.log("accepted", item.type, receipt);
          }
          if (item.bug) {
            const path = bugTarget(item, personal);
            jobFile(path, "bugs", "bugs");
            const { forwardChange } = await import("../feedback/ai/bug-events.mjs");
            const receipt = await forwardChange(read(path), item);
            if (receipt) console.log("accepted", "watch.bug.changed", receipt);
          }
          if (ws.readyState === 1) ws.send("ack:" + item.id);
        }
        delay = 1000;
        reading = false;
        if (wake) next();
      } catch {
        console.error("pending_delivery");
        ws.terminate();
      }
    });
    ws.on("close", () => {
      clearInterval(timer);
      setTimeout(start, delay);
      delay = Math.min(delay * 2, 30000);
    });
  }
  start();
}
if (import.meta.main) {
  process.umask(0o077);
  listen(process.argv[2]);
}
