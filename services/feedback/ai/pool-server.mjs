// The hub owns durable jobs. This service only leases a live executor for the current attempt.
import { createServer } from "node:http";
import { createServer as secureServer } from "node:https";
import { isIPv4, createServer as localServer } from "node:net";
import { lstatSync, unlinkSync } from "node:fs";
import { once } from "node:events";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { WebSocketServer } from "ws";
import {
  checkTurn,
  endpoint,
  lines,
  maxFrame,
  privateFile,
  privateSocket,
  send,
  settings,
  poolStatus,
  validId,
  validKey,
} from "./pool-protocol.mjs";

function session(args) {
  const index = checkTurn(args);
  if (index === undefined) return;
  const [, owner, id] = /^pool\.([a-z0-9-]+)\.([\w-]+)$/.exec(args[index]) ?? [];
  return { index, owner, id };
}
async function recoverSocket(socket) {
  const old = lstatSync(socket, { throwIfNoEntry: false });
  if (!old) return;
  if (!old.isSocket() || old.uid !== process.getuid()) throw Error("pool_socket_busy");
  try {
    await poolStatus(socket);
  } catch (error) {
    if (error.code === "ECONNREFUSED" && lstatSync(socket).ino === old.ino) {
      unlinkSync(socket);
      return;
    }
  }
  throw Error("pool_socket_busy");
}
export async function startPool({ port, socket, nodes, tls, revision, waitMs = 30000 }, audit = () => {}) {
  privateSocket(socket);
  if (
    !Number.isInteger(port) ||
    port < 0 ||
    port > 65535 ||
    !Number.isInteger(waitMs) ||
    waitMs < 1 ||
    waitMs > 300000 ||
    !Array.isArray(nodes) ||
    !nodes.length ||
    nodes.some((n) => !validId(n.id) || !validKey(n.token)) ||
    new Set(nodes.map((n) => n.id)).size !== nodes.length ||
    new Set(nodes.map((n) => n.token)).size !== nodes.length
  )
    throw Error("invalid_pool");
  const address = tls === undefined ? "127.0.0.1" : tls?.address;
  const network = Number(address?.split?.(".")[1]);
  if (tls !== undefined && (!isIPv4(address) || !address.startsWith("100.") || network < 64 || network > 127))
    throw Error("invalid_pool_tls");
  const credentials = tls && { cert: privateFile(tls.certFile), key: privateFile(tls.keyFile) };
  await recoverSocket(socket);
  const peers = new Map(),
    queue = new Set(),
    clients = new Set();
  const ordered = () => nodes.map((n) => peers.get(n.id)).filter(Boolean);
  const idle = () => ordered().filter((p) => p.ready && !p.job);
  const status = () => ({
    idle: idle().map((p) => p.id),
    busy: ordered()
      .filter((p) => p.job)
      .map((p) => p.id),
    waiting: queue.size,
    offline: nodes.filter((n) => !peers.has(n.id)).map((n) => n.id),
    draining: ordered()
      .filter((p) => !p.ready && !p.job)
      .map((p) => p.id),
  });
  function dispatch() {
    for (const job of queue) {
      const free = idle();
      const peer = free.find((p) => p.id === job.resume?.owner) ?? free[0];
      if (!peer) return;
      queue.delete(job);
      clearTimeout(job.timeout);
      if (job.client.destroyed) continue;
      peer.job = job;
      peer.ready = false;
      job.peer = peer;
      const { args } = job.turn;
      if (job.resume) {
        const { index, owner, id } = job.resume;
        if (peer.id === owner) args[index] = id;
        else {
          args.splice(index, 1);
          args.splice(3, 1);
        }
      }
      audit({ type: "assigned", id: job.id, run: job.run, node: peer.id });
      send(peer.ws, { turn: job.turn, id: job.id });
    }
  }
  const local = localServer((client) => {
    clients.add(client);
    let job;
    const fail = () => client.destroy();
    client.on("error", fail);
    client.on("close", () => {
      clients.delete(client);
      if (!job) return;
      queue.delete(job);
      clearTimeout(job.timeout);
      if (job.peer?.job === job) job.peer.ws.terminate();
    });
    client.setTimeout(5000, fail);
    lines(
      client,
      (frame) => {
        if (!job) {
          client.setTimeout(0);
          if (frame.status === true) return client.end(JSON.stringify(status()) + "\n");
          if (!Array.isArray(frame.args) || queue.size >= 128) return fail();
          const { args, timeZone, run } = frame;
          job = {
            id: randomUUID(),
            client,
            turn: { args, timeZone },
            run: Number.isSafeInteger(run) ? run : undefined,
            resume: session(args),
            timeout: setTimeout(() => {
              queue.delete(job);
              fail();
            }, waitMs),
          };
          queue.add(job);
          dispatch();
        } else if (job.peer?.job === job && typeof frame.reply === "string")
          send(job.peer.ws, { id: job.id, reply: frame.reply });
        else fail();
      },
      fail,
    );
  });
  const wss = new WebSocketServer({ noServer: true, maxPayload: maxFrame, perMessageDeflate: false });
  const deny = (_, res) => res.writeHead(404).end();
  const server = credentials ? secureServer(credentials, deny) : createServer(deny);
  server.on("upgrade", (req, tcp, head) => {
    const id = req.headers["x-node-id"];
    const node = nodes.find((n) => n.id === id);
    const reject = (code) => tcp.end("HTTP/1.1 " + code + " Rejected\r\nConnection: close\r\n\r\n");
    const token = req.headers.authorization?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
    if (
      req.url !== endpoint ||
      (revision !== undefined && (!/^[a-f0-9]{40}$/.test(revision) || req.headers["x-release"] !== revision)) ||
      req.headers.origin ||
      !node ||
      !token ||
      !timingSafeEqual(Buffer.from(node.token), Buffer.from(token))
    )
      return reject(403);
    if (peers.has(id)) return reject(409);
    wss.handleUpgrade(req, tcp, head, (ws) => {
      const p = { ws, id, alive: true, ready: false };
      peers.set(id, p);
      audit({ type: "connected", node: id });
      ws.on("error", () => ws.terminate());
      ws.on("pong", () => {
        p.alive = true;
      });
      ws.on("close", () => {
        peers.delete(id);
        audit({ type: "disconnected", node: id, id: p.job?.id, run: p.job?.run });
        if (p.job) p.job.client.destroy();
      });
      ws.on("message", (bytes) => {
        try {
          const frame = JSON.parse(bytes.toString());
          const job = p.job;
          if (!job && typeof frame.ready === "boolean") {
            p.ready = frame.ready;
            return dispatch();
          }
          if (!job || job.id !== frame.id || job.client.destroyed) throw Error();
          const { client } = job;
          if (client.writableLength > maxFrame) throw Error();
          if ([0, 1].includes(frame.exit)) {
            audit({ type: "exit", node: id, id: job.id, run: job.run, code: frame.exit });
            p.job = null;
            client.end(JSON.stringify({ exit: frame.exit }) + "\n");
          } else if (typeof frame.output === "string") {
            const event = JSON.parse(frame.output);
            if (event.type === "thread.started") {
              if (typeof event.thread_id !== "string" || !/^[\w-]{1,128}$/.test(event.thread_id)) throw Error();
              event.thread_id = "pool." + id + "." + event.thread_id;
            }
            client.write(JSON.stringify({ output: JSON.stringify(event) }) + "\n");
          } else if (typeof frame.request === "string") {
            const request = JSON.parse(frame.request);
            if (!request || Array.isArray(request) || typeof request.method !== "string") throw Error();
            client.write(JSON.stringify({ request: JSON.stringify(request) }) + "\n");
          } else throw Error();
        } catch {
          ws.terminate();
        }
      });
    });
  });
  server.listen(port, address);
  await once(server, "listening");
  try {
    local.listen(socket);
    await once(local, "listening");
  } catch (e) {
    server.close();
    throw e;
  }
  const timer = setInterval(() => {
    for (const p of peers.values()) {
      if (!p.alive) p.ws.terminate();
      else {
        p.alive = false;
        p.ws.ping();
      }
    }
  }, 10000);
  return {
    port: server.address().port,
    status,
    async close() {
      clearInterval(timer);
      for (const c of clients) c.destroy();
      for (const p of peers.values()) p.ws.terminate();
      wss.close();
      await Promise.all([server, local].map((s) => new Promise((resolve) => s.close(resolve))));
    },
  };
}
if (import.meta.main) {
  process.umask(0o077);
  const config = settings(process.argv[2]);
  if (process.argv[3] === "status") {
    console.log(JSON.stringify(await poolStatus(config.socket)));
  } else {
    const pool = await startPool(config, (event) =>
      console.log(JSON.stringify({ at: new Date().toISOString(), ...event })),
    );
    const close = () => void pool.close();
    process.once("SIGTERM", close);
    process.once("SIGINT", close);
  }
}
