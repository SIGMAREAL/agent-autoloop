// Empty commit notifications only. The authoritative delivery rows remain in the outbox.
import pg from "pg";
import { spawn } from "node:child_process";
import { Duplex } from "node:stream";
const channel = "petwins_wecom_delivery";
const bridge = `python3 -B -c 'import json,os
from pathlib import Path
assert json.loads(Path("/etc/petwins/host-role.json").read_text())["role"]=="production"
container=json.loads(Path("/opt/petwins/deploy/release-host.json").read_text())["postgresContainer"]
os.execlp("docker","docker","exec","-i",container,"nc","127.0.0.1","5432")'`;

// Reuse the production reader's SSH identity. No exposed port, password or database URL.
export function listenerClient({ sshHost, readonlyRole }) {
  if (sshHost !== "petwins-production" || readonlyRole !== "petwins_autoloop_readonly")
    throw Error("unapproved_notification_reader");
  const child = spawn(
    "/usr/bin/ssh",
    [
      "-T",
      "-S",
      "none",
      "-o",
      "BatchMode=yes",
      "-o",
      "StrictHostKeyChecking=yes",
      "-o",
      "ConnectTimeout=10",
      "-o",
      "ServerAliveInterval=15",
      "-o",
      "ServerAliveCountMax=2",
      sshHost,
      bridge,
    ],
    { stdio: ["pipe", "pipe", "ignore"] },
  );
  const stream = Duplex.from({ readable: child.stdout, writable: child.stdin });
  stream.setNoDelay = () => {};
  stream.connect = () => queueMicrotask(() => stream.emit("connect"));
  child.on("error", () => stream.destroy(new Error("notification_transport_failed")));
  child.once("exit", () => stream.destroy());
  stream.once("close", () => child.kill());
  return new pg.Client({
    user: readonlyRole,
    database: "petwins_backend",
    application_name: "assistant-wecom-review",
    options: "-c default_transaction_read_only=on",
    stream,
    ssl: false,
    connectionTimeoutMillis: 15000,
    query_timeout: 15000,
  });
}

export async function subscribe(client, drain, signal) {
  let active,
    pending = false,
    closed = false;
  const { promise, resolve, reject } = Promise.withResolvers();
  const disconnect = () => reject(Error("notification_disconnected"));
  const wake = () => {
    if (closed) return;
    pending = true;
    if (!active)
      active = (async () => {
        while (pending && !closed) {
          pending = false;
          await drain();
        }
      })()
        .catch(reject)
        .finally(() => {
          active = null;
          if (pending && !closed) wake();
        });
  };
  const event = (msg) => {
    if (msg.channel === channel && !msg.payload) wake();
  };
  const stop = () => resolve();
  signal.addEventListener("abort", stop, { once: true });
  client.on("error", disconnect);
  client.on("end", disconnect);
  client.on("notification", event);
  void (async () => {
    await client.connect();
    await client.query("LISTEN petwins_wecom_delivery");
    wake();
  })().catch(reject);
  try {
    if (signal.aborted) stop();
    await promise;
  } finally {
    closed = true;
    signal.removeEventListener("abort", stop);
    client.off("notification", event);
    await client.end();
    await active;
  }
}
