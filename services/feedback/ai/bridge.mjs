// One private pool or SSH stdio stream per turn. The only MCP server is a child on the worker that owns the inbox.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { PassThrough } from "node:stream";
import { once } from "node:events";

export function remoteArgs(args) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "-c" && /^(model_catalog_json|mcp_servers\.feedback\.(command|args|env\..+?))=/.test(args[i + 1])) {
      i++;
      continue;
    }
    out.push(args[i]);
  }
  return out;
}
export function command({ host, node, peer }) {
  if (
    !/^[a-zA-Z0-9][a-zA-Z0-9.-]*$/.test(host ?? "") ||
    ![node, peer].every((s) => typeof s === "string" && /^\/[a-zA-Z0-9_.\/-]+$/.test(s))
  )
    throw Error("invalid_bridge_config");
  return [
    "-T",
    "-o",
    "BatchMode=yes",
    "-o",
    "StrictHostKeyChecking=yes",
    "-o",
    "ClearAllForwardings=yes",
    "-o",
    "ConnectTimeout=6",
    "-o",
    "ServerAliveInterval=5",
    "-o",
    "ServerAliveCountMax=2",
    host,
    node,
    peer,
  ];
}
const reads = new Set([
  "read_context",
  "find_evidence",
  "read_table",
  "read_feedback",
  "read_request",
  "find_issues",
  "read_issue",
  "inspect_bug",
  "my_permissions",
  "search_chat_history",
  "read_history_image",
  "search_assets",
  "read_asset",
  "list_pull_requests",
  "read_shared_document",
  "read_shared_document_image",
  "get_operations_stats",
  "get_new_user_drag_report",
  "get_pet_creation_history",
  "query_production_data",
  "business_catalog",
]);
export function safeToRepeat(line) {
  const request = JSON.parse(line);
  return request.method !== "tools/call" || reads.has(request.params?.name);
}
export function launch(peer, args, configPath, ssh = "/usr/bin/ssh") {
  const stdout = new PassThrough();
  const child = peer.socket
    ? spawn(process.execPath, [fileURLToPath(new URL("./pool-link.mjs", import.meta.url)), peer.socket], {
        stdio: ["pipe", "pipe", "inherit"],
      })
    : spawn(ssh, command(peer), { stdio: ["pipe", "pipe", "inherit"] });
  child.stdin.on("error", () => {});
  child.stdin.write(
    JSON.stringify({
      ...(peer.socket && { run: Number(process.env.AGENT_AUTOLOOP_RUN) }),
      args: remoteArgs(args),
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    }) + "\n",
  );
  let mcp,
    risky = false,
    completed = false;
  child.stdout.setEncoding("utf8");
  const lines = createInterface({ input: child.stdout });
  const send = (reply) => child.stdin.write(JSON.stringify({ reply }) + "\n");
  lines.on("line", (line) => {
    try {
      const frame = JSON.parse(line);
      if (typeof frame.output === "string") {
        const event = JSON.parse(frame.output);
        if (event.type?.startsWith("bridge.")) throw Error("reserved_frame");
        if (event.type === "turn.completed") completed = true;
        if (event.type === "turn.failed") completed = false;
        stdout.write(frame.output + "\n");
      } else if (typeof frame.request === "string") {
        if (!mcp) {
          mcp = spawn(
            process.execPath,
            [fileURLToPath(new URL("./mcp.mjs", import.meta.url)), "--config", configPath],
            { stdio: ["pipe", "pipe", "inherit"] },
          );
          mcp.stdin.on("error", () => child.kill());
          createInterface({ input: mcp.stdout }).on("line", send);
          mcp.on("error", () => child.kill());
          mcp.on("exit", () => {
            if (!completed) child.kill();
          });
        }
        if (completed) throw Error("late_request");
        if (!safeToRepeat(frame.request)) risky = true;
        mcp.stdin.write(frame.request + "\n");
      }
    } catch {
      child.kill();
    }
  });
  const closed = once(child, "close")
    .then(([code]) => {
      if (!completed && risky) return 76;
      if (completed) return 0;
      if (code === 255) return 75;
      return code === 0 ? 0 : 1;
    })
    .catch(() => (risky ? 76 : 75))
    .finally(() => {
      mcp?.stdin.end();
      mcp?.kill();
    });
  return {
    child,
    closed,
    stdout,
    get pending() {
      return risky;
    },
  };
}
