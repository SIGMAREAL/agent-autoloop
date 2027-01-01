// A private local stream carries one turn. Only the executor socket crosses machines.
import { lstatSync, readFileSync } from "node:fs";
import { dirname, isAbsolute } from "node:path";
import { connect } from "node:net";
import { createInterface } from "node:readline";

export const endpoint = "/v1/executors";
export const maxFrame = 32 * 1024 * 1024;
export const validId = (id) => typeof id === "string" && /^[a-z][a-z0-9-]{0,47}$/.test(id);
export const validKey = (key) => typeof key === "string" && /^[a-f0-9]{64}$/.test(key);
export function privateFile(file) {
  const s = lstatSync(file);
  if (!s.isFile() || s.uid !== process.getuid() || s.mode & 0o077) throw Error("private_settings_required");
  return readFileSync(file, "utf8");
}
export function settings(file) {
  return JSON.parse(privateFile(file));
}
export function privateSocket(path) {
  const s = lstatSync(dirname(path));
  if (
    !isAbsolute(path) ||
    Buffer.byteLength(path) > 100 ||
    !s.isDirectory() ||
    s.uid !== process.getuid() ||
    s.mode & 0o077
  )
    throw Error("private_socket_required");
}
export function lines(input, handle, failed) {
  const reader = createInterface({ input });
  reader.on("error", failed);
  reader.on("line", (line) => {
    try {
      if (Buffer.byteLength(line) > maxFrame) throw Error();
      handle(JSON.parse(line));
    } catch {
      failed();
    }
  });
}
export function send(ws, frame) {
  const text = JSON.stringify(frame);
  if (ws.readyState !== 1 || ws.bufferedAmount > maxFrame || Buffer.byteLength(text) > maxFrame) return ws.terminate();
  ws.send(text);
}

export async function poolStatus(path) {
  privateSocket(path);
  const socket = connect(path);
  socket.setTimeout(3000, () => socket.destroy(Error("pool_timeout")));
  socket.write('{"status":true}\n');
  let data = "";
  for await (const chunk of socket) data += chunk;
  return JSON.parse(data);
}

// Validate again on the executor. Never accept a program, extra tool server, working directory or shell option.
export function checkTurn(args) {
  const invalid = () => {
    throw Error("invalid_pool_turn");
  };
  if (
    !Array.isArray(args) ||
    !args.every((s) => typeof s === "string") ||
    args.length < 5 ||
    args[0] !== "exec" ||
    args[1] !== "--ignore-user-config" ||
    args[2] !== "--ignore-rules"
  )
    invalid();
  const resume = args[3] === "resume";
  let index;
  const last = args.length - 1;
  for (let i = resume ? 4 : 3; i < last; i++) {
    const arg = args[i];
    if (arg === "--json" || arg === "--skip-git-repo-check") continue;
    if (arg === "-m" || arg === "--disable") {
      if (++i >= last || !/^\w[\w./:-]*$/.test(args[i])) invalid();
    } else if (arg === "-c") {
      if (++i >= last) invalid();
      const s = args[i],
        eq = s.indexOf("=");
      if (eq < 1) invalid();
      const key = s.slice(0, eq),
        raw = s.slice(eq + 1),
        value = JSON.parse(raw);
      if (JSON.stringify(value) !== raw) invalid();
      if (
        ["model", "model_reasoning_effort", "service_tier"].includes(key) &&
        typeof value === "string" &&
        /^[\w./:-]+$/.test(value)
      )
        continue;
      if (
        [
          'sandbox_mode="read-only"',
          'approval_policy="never"',
          'web_search="disabled"',
          "mcp_servers.feedback.required=true",
        ].includes(s)
      )
        continue;
      if (
        /^mcp_servers\.feedback\.(startup|tool)_timeout_sec$/.test(key) &&
        Number.isSafeInteger(value) &&
        value > 0 &&
        value <= 900
      )
        continue;
      if (
        key === "mcp_servers.feedback.enabled_tools" &&
        Array.isArray(value) &&
        value.every((v) => typeof v === "string" && /^\w+$/.test(v))
      )
        continue;
      if (/^mcp_servers\.feedback\.tools\.\w+\.approval_mode$/.test(key) && value === "approve") continue;
      invalid();
    } else if (resume && index === undefined && /^[\w][\w.-]{0,200}$/.test(arg)) index = i;
    else invalid();
  }
  if (resume && index === undefined) invalid();
  return index;
}
