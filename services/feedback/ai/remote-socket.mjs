// The worker sends its trusted request path once, before Codex can send MCP frames.
import { createServer, connect } from "node:net";
import { lstatSync, unlinkSync } from "node:fs";
import { dirname } from "node:path";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

function privateDir(path) {
  const st = lstatSync(dirname(path));
  if (!st.isDirectory() || st.uid !== process.getuid() || st.mode & 0o077) throw Error("private_socket_required");
}
export function forward(path, config, context) {
  privateDir(path);
  const socket = connect(path);
  socket.once("error", () => process.exit(1));
  socket.once("close", (error) => process.exit(error ? 1 : 0));
  socket.write(JSON.stringify({ config, context }) + "\n");
  socket.pipe(process.stdout);
  process.stdin.pipe(socket);
}
export function workers(path, configs, openTools) {
  privateDir(path);
  if (lstatSync(path, { throwIfNoEntry: false })?.isSocket()) unlinkSync(path);
  return createServer((socket) => {
    let header = Buffer.alloc(0);
    socket.on("error", () => socket.destroy());
    socket.setTimeout(5000, () => socket.destroy());
    socket.on("data", start);
    async function start(chunk) {
      try {
        header = Buffer.concat([header, chunk]);
        const end = header.indexOf(10);
        if (end > 8192 || (end < 0 && header.length > 8192)) throw Error();
        if (end < 0) return;
        socket.pause();
        socket.off("data", start);
        socket.setTimeout(0);
        const { config, context } = JSON.parse(header.subarray(0, end));
        if (!configs.includes(config) || typeof context !== "string" || !context) throw Error();
        const session = await openTools(config, context);
        if (socket.destroyed) return await session.close();
        socket.once("close", () => void session.close());
        socket.unshift(header.subarray(end + 1));
        await session.server.connect(new StdioServerTransport(socket, socket));
        socket.resume();
      } catch {
        socket.destroy();
      }
    }
  }).listen(path);
}
