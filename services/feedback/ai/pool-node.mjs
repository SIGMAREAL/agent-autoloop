import { quality } from "./quality.mjs";
// Outbound only. One connection and at most one Codex process per registered machine.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { loadavg, availableParallelism } from "node:os";
import { accessSync, constants } from "node:fs";
import { isAbsolute } from "node:path";
import WebSocket from "ws";
import {
  checkTurn,
  endpoint,
  lines,
  maxFrame,
  privateFile,
  send,
  settings,
  validId,
  validKey,
} from "./pool-protocol.mjs";
export function joinPool({ url, id, token, peerFile, caFile, revision, maxLoadPerCore }) {
  const u = new URL(url);
  if (
    !validId(id) ||
    !validKey(token) ||
    !isAbsolute(peerFile) ||
    u.username ||
    u.password ||
    u.search ||
    u.hash ||
    u.pathname !== endpoint ||
    !(u.protocol === "wss:" || (u.protocol === "ws:" && u.hostname === "127.0.0.1")) ||
    (maxLoadPerCore !== undefined && (!Number.isFinite(maxLoadPerCore) || maxLoadPerCore <= 0))
  )
    throw Error("invalid_node");
  const ca = caFile === undefined ? undefined : privateFile(caFile);
  const config = settings(peerFile);
  if (!isAbsolute(config.cwd) || !isAbsolute(config.codexProgram)) throw Error("invalid_peer");
  accessSync(config.codexProgram, constants.X_OK);
  accessSync(config.cwd, constants.X_OK);
  let current,
    stopped = false,
    timer,
    child,
    backoff = 500;
  function open() {
    if (stopped) return;
    const ws = (current = new WebSocket(url, {
      ca,
      rejectUnauthorized: true,
      headers: { authorization: "Bearer " + token, "x-node-id": id, ...(revision ? { "x-release": revision } : {}) },
      maxPayload: maxFrame,
      perMessageDeflate: false,
      handshakeTimeout: 8000,
    }));
    let job, ready, watch;
    const fail = () => ws.terminate();
    const pulse = () => {
      clearTimeout(watch);
      watch = setTimeout(fail, 30000);
    };
    function advertise() {
      if (job || ws.readyState !== 1) return;
      const free = !maxLoadPerCore || loadavg()[0] < maxLoadPerCore * availableParallelism();
      if (ready !== free) send(ws, { ready: (ready = free) });
    }
    const refresh = setInterval(advertise, 5000);
    ws.on("open", () => {
      backoff = 500;
      pulse();
      advertise();
    });
    ws.on("ping", pulse);
    ws.on("error", fail);
    ws.on("close", () => {
      clearTimeout(watch);
      clearInterval(refresh);
      const reconnect = () => {
        if (!stopped) timer = setTimeout(open, backoff + Math.floor(Math.random() * 250));
        backoff = Math.min(30000, backoff * 2);
      };
      if (child) {
        child.once("close", reconnect);
        child.kill();
      } else reconnect();
    });
    ws.on("message", (bytes) => {
      try {
        const frame = JSON.parse(bytes.toString());
        if (job) {
          if (job !== frame.id || typeof frame.reply !== "string") throw Error();
          child.stdin.write(JSON.stringify({ reply: frame.reply }) + "\n");
          return;
        }
        if (!frame.id || !frame.turn) throw Error();
        checkTurn(frame.turn.args);
        frame.turn.args.splice(-1, 0, "-c", "developer_instructions=" + JSON.stringify(quality()));
        job = frame.id;
        ready = undefined;
        child = spawn(
          process.execPath,
          [fileURLToPath(new URL("./bridge-peer.mjs", import.meta.url)), "node", peerFile],
          { stdio: ["pipe", "pipe", "inherit"] },
        );
        child.on("error", fail);
        child.stdin.on("error", fail);
        lines(child.stdout, (output) => send(ws, { ...output, id: job }), fail);
        child.once("close", (code) => {
          if (ws.readyState === 1) send(ws, { id: job, exit: code === 0 ? 0 : 1 });
          child = null;
          job = null;
          advertise();
        });
        child.stdin.write(JSON.stringify(frame.turn) + "\n");
      } catch {
        fail();
      }
    });
  }
  open();
  return {
    close() {
      stopped = true;
      clearTimeout(timer);
      current.terminate();
    },
  };
}
if (import.meta.main) {
  process.umask(0o077);
  const agent = joinPool(settings(process.argv[2]));
  process.once("SIGINT", agent.close);
  process.once("SIGTERM", agent.close);
}
