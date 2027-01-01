// Preserve the SSH transport's exit contract for existing codex-bridge adapters.
import { connect } from "node:net";
import { lines, privateSocket } from "./pool-protocol.mjs";
const path = process.argv[2];
privateSocket(path);
const socket = connect(path);
const lost = () => process.exit(255);
socket.on("error", lost);
socket.on("close", lost);
process.stdin.pipe(socket);
lines(
  socket,
  (frame) => {
    if (frame.exit !== undefined) {
      socket.removeListener("close", lost);
      process.stdout.write("", () => process.exit(frame.exit));
    } else process.stdout.write(JSON.stringify(frame) + "\n");
  },
  lost,
);
