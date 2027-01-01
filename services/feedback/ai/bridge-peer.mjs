// Installed on the preferred computer. No local inbox, platform token, hub key or network listener.
import { createServer, connect } from "node:net";
import { mkdtempSync, rmSync, readFileSync, lstatSync } from "node:fs";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { join } from "node:path";
import { once } from "node:events";

process.umask(0o077);
if (process.argv[2] === "mcp") {
  const socket = connect(process.argv[3]);
  process.stdin.pipe(socket).pipe(process.stdout);
  socket.on("close", () => process.exit());
} else {
  const file = process.argv[2] === "node" ? process.argv[3] : new URL("./peer.private", import.meta.url);
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.uid !== process.getuid() || stat.mode & 0o077) throw Error("private_peer_required");
  const config = JSON.parse(readFileSync(file, "utf8"));
  const dir = mkdtempSync("/tmp/aloop-");
  const socketPath = join(dir, "mcp");
  let socket, child;
  const send = (frame) => process.stdout.write(JSON.stringify(frame) + "\n");
  const server = createServer((client) => {
    if (socket) return client.destroy();
    socket = client;
    client.on("error", () => {});
    createInterface({ input: client }).on("line", (request) => send({ request }));
  });
  server.listen(socketPath);
  await once(server, "listening");
  const stop = () => {
    if (child) {
      child.kill();
      setTimeout(() => child.kill("SIGKILL"), 3000).unref();
    } else process.exit(1);
  };
  process.on("exit", () => rmSync(dir, { recursive: true, force: true }));
  for (const signal of ["SIGHUP", "SIGTERM", "SIGINT"]) process.on(signal, stop);
  process.stdout.on("error", stop);
  const input = createInterface({ input: process.stdin });
  input.on("close", stop);
  input.on("line", (line) => {
    const frame = JSON.parse(line);
    if (child) {
      if (typeof frame.reply === "string") socket?.write(frame.reply + "\n");
      return;
    }
    const args = frame.args;
    if (args[0] !== "exec" || !args.includes("--ignore-user-config") || !args.includes("--ignore-rules"))
      throw Error("invalid_bridge_command");
    const prompt = args.pop();
    const cfg = {
      sandbox_mode: "read-only",
      approval_policy: "never",
      "mcp_servers.feedback.command": process.execPath,
      "mcp_servers.feedback.args": [import.meta.filename, "mcp", socketPath],
    };
    for (const [k, v] of Object.entries(cfg)) args.push("-c", k + "=" + JSON.stringify(v));
    args.push("--disable", "shell_tool", "-");
    const env = {
      ...process.env,
      TZ: new Intl.DateTimeFormat("en", { timeZone: frame.timeZone }).resolvedOptions().timeZone,
      ...(config.proxy ? { HTTPS_PROXY: config.proxy, HTTP_PROXY: config.proxy } : {}),
    };
    child = spawn(config.codexProgram, args, { cwd: config.cwd, env, stdio: ["pipe", "pipe", "inherit"] });
    child.stdin.on("error", () => {});
    child.stdin.end(prompt);
    createInterface({ input: child.stdout }).on("line", (output) => send({ output }));
    child.on("error", () => process.exit(1));
    child.on("close", (code) => process.stdout.write("", () => process.exit(code === 0 ? 0 : 1)));
  });
}
