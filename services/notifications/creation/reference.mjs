import { createHash } from "node:crypto";
import { createConnection } from "node:net";

const path = /^creation-orchestrator\/([a-f0-9]{64})\/\d{4}-[a-f0-9]{64}-([a-f0-9]{64})\.jpg$/;
export function referenceFor(row) {
  const match = path.exec(row.reference_key || "");
  if (!match || !row.session_id || match[1] !== createHash("sha256").update(row.session_id).digest("hex")) return;
  return () =>
    new Promise((resolve, reject) => {
      const chunks = [];
      const socket = createConnection("/run/petwins-reference/photo.sock", () => socket.write(match[0] + "\n"));
      socket.setTimeout(8000, () => socket.destroy(Error("reference_timeout")));
      socket.on("error", reject);
      socket.on("data", (chunk) => {
        if (socket.bytesRead > 2 * 1024 * 1024) socket.destroy(Error("oversize_reference"));
        else chunks.push(chunk);
      });
      socket.on("end", () => {
        const bytes = Buffer.concat(chunks);
        if (!bytes.length || createHash("sha256").update(bytes).digest("hex") !== match[2])
          reject(Error("invalid_reference"));
        else resolve(bytes);
      });
    });
}
