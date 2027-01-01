// Only the Build Host's own machine contacts its rollout endpoint. Its token never leaves that machine.
import { networkInterfaces } from "node:os";
import { execFile } from "node:child_process";
import { pathToFileURL } from "node:url";
import { z } from "zod";
const address = z.string().ip({ version: "v4" });
export async function localRollouts(ip, body) {
  if (
    !Object.values(networkInterfaces())
      .flat()
      .some((v) => v.address === ip)
  )
    throw Error("local_authority_required");
  const call = async (path, options = {}) => {
    const response = await fetch("http://" + address.parse(ip) + ":5199/api/" + path, {
      method: "GET",
      redirect: "error",
      signal: AbortSignal.timeout(30000),
      ...options,
    });
    if (!response.ok) throw Error("rollout_unavailable");
    return response.json();
  };
  if (!body) return call("rollouts");
  const { protocolVersion, token } = await call("host");
  if (protocolVersion !== 1 || !/^[a-f0-9]{64}$/.test(token)) throw Error("invalid_build_host");
  return call("rollouts", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-petwins-build-token": token },
    body: JSON.stringify(body),
  });
}
export function host(config, body) {
  const ip = address.parse(config.rolloutHost);
  if (!config.rolloutViaSSH) return localRollouts(ip, body);
  return new Promise((resolve, reject) => {
    const child = execFile(
      "/usr/bin/ssh",
      [
        "-T",
        "-o",
        "BatchMode=yes",
        "-o",
        "StrictHostKeyChecking=yes",
        "-o",
        "ConnectTimeout=6",
        ip,
        "~/.local/share/autoloop-fleet/node-v26.0.0-darwin-arm64/bin/node ~/.local/share/autoloop-fleet/current/services/feedback/ai/rollout-host.mjs",
      ],
      { timeout: 65000, maxBuffer: 131072 },
      (error, stdout) => {
        try {
          if (error) throw error;
          resolve(JSON.parse(stdout));
        } catch {
          reject(Error("rollout_unavailable"));
        }
      },
    );
    child.stdin.on("error", () => reject(Error("rollout_unavailable")));
    child.stdin.end(JSON.stringify({ ip, body }));
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let input = "";
  for await (const chunk of process.stdin) {
    input += chunk;
    if (input.length > 4096) throw Error("invalid_request");
  }
  const { ip, body } = JSON.parse(input);
  process.stdout.write(JSON.stringify(await localRollouts(ip, body)));
}
