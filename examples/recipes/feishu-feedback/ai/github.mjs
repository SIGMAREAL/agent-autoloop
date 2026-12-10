import { spawn } from "node:child_process";

export function safeDiagnostic(value) {
  return String(value || "")
    .slice(0, 8000)
    .replace(/\b(?:Bearer|token)\s+[^\s,;]+/gi, "[credential]")
    .replace(/\b(?:github_pat_|gh[pousr]_|sk-)[A-Za-z0-9_-]+/g, "[credential]")
    .replace(/([?&](?:access_token|token|key)=)[^\s&]+/gi, "$1[credential]")
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[email]")
    .slice(0, 1600);
}

export function githubFailure(error) {
  const d = error.diagnostics || {};
  return {
    outcome: error.outcome === "rejected" ? "rejected" : "uncertain",
    diagnostics: {
      message: safeDiagnostic(d.message || error.message || "GitHub request failed"),
      ...(Number.isInteger(d.httpStatus) ? { httpStatus: d.httpStatus } : {}),
      ...(d.requestId ? { requestId: safeDiagnostic(d.requestId) } : {}),
      ...(Number.isInteger(d.exitCode) ? { exitCode: d.exitCode } : {}),
      ...(d.signal ? { signal: safeDiagnostic(d.signal) } : {}),
      ...(d.transport ? { transport: safeDiagnostic(d.transport) } : {}),
    },
  };
}

export async function ghRequest(
  method,
  path,
  data,
  { program = "/opt/homebrew/bin/gh", signal, timeoutMs = 120_000 } = {},
) {
  const args = ["api", "--include", "--method", method, path];
  if (method === "GET" && data)
    for (const [key, value] of Object.entries(data)) args.push("--raw-field", `${key}=${value}`);
  else if (data) args.push("--input", "-");
  const timeout = AbortSignal.timeout(timeoutMs);
  return new Promise((resolve, reject) => {
    const env = { ...process.env };
    delete env.GH_DEBUG;
    const child = spawn(program, args, {
      stdio: ["pipe", "pipe", "pipe"],
      env,
      signal: AbortSignal.any([timeout, ...(signal ? [signal] : [])]),
    });
    let stdout = "",
      stderr = "",
      bytes = 0,
      spawnError,
      overflow = false;
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (part) => {
      bytes += Buffer.byteLength(part);
      if (bytes > 4 * 1024 * 1024) {
        overflow = true;
        child.kill();
      } else stdout += part;
    });
    child.stderr.on("data", (part) => {
      stderr = (stderr + part).slice(0, 8000);
    });
    child.on("error", (e) => {
      spawnError = e;
    });
    child.on("close", (code, killedBy) => {
      let body = stdout,
        headers = "",
        httpStatus;
      while (/^HTTP\/\S+ \d{3}/.test(body)) {
        const split = body.match(/\r?\n\r?\n/);
        if (!split) break;
        headers = body.slice(0, split.index);
        httpStatus = Number(headers.match(/^HTTP\/\S+ (\d{3})/)[1]);
        body = body.slice(split.index + split[0].length);
      }
      httpStatus ??= Number(stderr.match(/\bHTTP (\d{3})\b/)?.[1]) || undefined;
      let parsed;
      try {
        parsed = JSON.parse(body);
      } catch {}
      if (code === 0 && !spawnError && !overflow && parsed !== undefined && (!httpStatus || httpStatus < 400))
        return resolve(parsed);
      const diagnostics = {
        message: safeDiagnostic(
          [
            parsed?.message,
            Array.isArray(parsed?.errors)
              ? parsed.errors
                  .slice(0, 10)
                  .map((e) =>
                    typeof e === "string" ? e : [e.resource, e.field, e.code, e.message].filter(Boolean).join(" "),
                  )
                  .join("; ")
              : "",
            stderr || spawnError?.message,
          ]
            .filter(Boolean)
            .join("; ") || "GitHub response is not valid JSON",
        ),
        ...(httpStatus ? { httpStatus } : {}),
        ...(headers.match(/^x-github-request-id:\s*(.+)$/im)
          ? { requestId: headers.match(/^x-github-request-id:\s*(.+)$/im)[1].trim() }
          : {}),
        ...(Number.isInteger(code) ? { exitCode: code } : {}),
        ...(killedBy ? { signal: killedBy } : {}),
        ...(spawnError || overflow
          ? { transport: overflow ? "output_limit" : timeout.aborted ? "timeout" : spawnError.code || "cancelled" }
          : {}),
      };
      const rejected =
        [400, 401, 403, 404, 405, 409, 410, 415, 422, 429].includes(httpStatus) ||
        ["ENOENT", "EACCES"].includes(spawnError?.code);
      reject(
        Object.assign(new Error(code === 0 ? "github_invalid_response" : "github_request_failed"), {
          outcome: rejected ? "rejected" : "uncertain",
          diagnostics,
        }),
      );
    });
    child.stdin.on("error", () => {});
    child.stdin.end(method !== "GET" && data ? JSON.stringify(data) : undefined);
  });
}
