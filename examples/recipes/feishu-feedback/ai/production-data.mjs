import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";

export function validateReadQuery(value) {
  if (typeof value !== "string" || !value.trim() || value.length > 20000) throw new Error("read_query_required");
  const sql = value.trim().replace(/;\s*$/, "");
  // Keep the accepted subset lexically identical to PostgreSQL's ordinary quotes.
  if (/[\\$\0]/.test(sql) || sql.includes("/*") || sql.includes("*/")) throw new Error("read_query_required");
  const tokens = sql.replace(/'(?:''|[^'])*'|"(?:""|[^"])*"|--[^\r\n]*/g, " ");
  if (
    !/^\s*(SELECT|WITH)\b/i.test(tokens) ||
    /[;\\]/.test(tokens) ||
    /\b(INSERT|UPDATE|DELETE|MERGE|COPY|ALTER|DROP|CREATE|TRUNCATE|GRANT|REVOKE|CALL|DO|VACUUM|SET|RESET|BEGIN|COMMIT|ROLLBACK|EXECUTE|PREPARE)\b/i.test(
      tokens,
    )
  )
    throw new Error("read_query_required");
  return sql;
}

export async function readProduction(config, request, signal) {
  if (
    !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,100}$/.test(config?.sshHost || "") ||
    !/^[a-z_][a-z0-9_]{0,62}$/.test(config?.readonlyRole || "")
  )
    throw new Error("invalid_ops_host");
  const data = Buffer.from(JSON.stringify({ ...request, readonlyRole: config.readonlyRole })).toString("base64");
  const source = Buffer.concat([
    Buffer.from(`import json,base64\nOPS_REQUEST=json.loads(base64.b64decode('${data}'))\n`),
    readFileSync(new URL("./production-data-reader.py", import.meta.url)),
  ]);
  const raw = await new Promise((resolve, reject) => {
    const child = spawn(
      "/usr/bin/ssh",
      [
        "-T",
        "-S",
        "none",
        "-o",
        "ControlMaster=no",
        "-o",
        "BatchMode=yes",
        "-o",
        "StrictHostKeyChecking=yes",
        "-o",
        "ConnectTimeout=10",
        config.sshHost,
        "python3 -B -",
      ],
      {
        stdio: ["pipe", "pipe", "pipe"],
        signal: AbortSignal.any([AbortSignal.timeout(45_000), ...(signal ? [signal] : [])]),
      },
    );
    const chunks = [];
    let size = 0;
    child.stdout.on("data", (chunk) => {
      size += chunk.length;
      if (size > 4 * 1024 * 1024) child.kill();
      else chunks.push(chunk);
    });
    child.stderr.resume();
    child.once("error", () => reject(new Error("ops_query_unavailable")));
    child.once("close", (code) =>
      code === 0 && size <= 4 * 1024 * 1024
        ? resolve(Buffer.concat(chunks))
        : reject(new Error("ops_query_unavailable")),
    );
    child.stdin.on("error", () => {});
    child.stdin.end(source);
  });
  return JSON.parse(raw);
}

export async function queryProductionData(config, { sql, limit = 100 }, signal) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new Error("invalid_row_limit");
  return readProduction(config, { mode: "sql", sql: validateReadQuery(sql), limit }, signal);
}
