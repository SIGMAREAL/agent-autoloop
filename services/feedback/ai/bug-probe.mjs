// Privileged side of the diagnosis tool. The checkout and every dependency stay read-only.
// All code from the inspected project executes in a separate, offline process.
import { realpathSync, existsSync, mkdirSync, writeFileSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { jobRight } from "../../../platforms/core/rbac.mjs";

export function probeSpec(dir, spec, files) {
  const path = resolve(dir, spec);
  if (
    !/^tests\/[\w./-]+\.(test|spec)\.[jt]sx?$/.test(spec) ||
    !files.has(spec) ||
    !path.startsWith(realpathSync(dir) + "/") ||
    realpathSync(path) !== path
  )
    throw Error("invalid_spec");
  return spec;
}

export function sandbox(work, output, node, driver) {
  const read = [
    work,
    realpathSync(join(node, "../..")),
    realpathSync(driver),
    join(homedir(), "Library/Caches/ms-playwright"),
    output,
  ];
  const paths = (list) => list.map((p) => "(subpath " + JSON.stringify(p) + ")").join(" ");
  return (
    "(version 1)(allow default)(deny network*)" +
    "(deny file-write* (require-not (require-any (subpath " +
    JSON.stringify(output) +
    ') (literal "/dev/null") (literal "/dev/tty"))))' +
    '(deny file-read-data (require-all (require-any (subpath "/Users") (subpath "/Volumes") (subpath "/private/var/folders") (subpath "/private/tmp")) (require-not (require-any ' +
    paths(read) +
    "))))" +
    "(deny file-read* (subpath " +
    JSON.stringify(join(work, ".git")) +
    "))" +
    "(deny appleevent-send)(deny process-info* (target others))(deny signal (target others))"
  );
}
export function runProbe(config, request) {
  jobRight(config.authority, "bugs", "bugs");
  if (process.platform !== "darwin") throw Error("requires_mac_probe");
  const dir = realpathSync(config.dir),
    node = realpathSync(config.node);
  const kind = request.kind;
  const args = [];
  const driver = fileURLToPath(new URL("./bug-browser.mjs", import.meta.url));
  if (kind === "unit") {
    const files = new Set(
      execFileSync("/usr/bin/git", ["ls-files", "-z", "tests"], {
        cwd: dir,
        encoding: "utf8",
        maxBuffer: 8 * 1024 * 1024,
      }).split("\0"),
    );
    args.push(
      "node_modules/vitest/vitest.mjs",
      "run",
      probeSpec(dir, request.spec, files),
      "--no-cache",
      "--maxWorkers=1",
      "--configLoader",
      "runner",
    );
  } else if (kind === "browser") args.push(driver);
  else throw Error("unknown_tool");
  const id = randomUUID();
  const output = join(realpathSync(config.output), id);
  mkdirSync(output, { mode: 0o700 });
  const env = {
    PATH: join(node, "..") + ":/usr/bin:/bin",
    HOME: output,
    CI: "1",
    TMPDIR: output,
    XDG_CACHE_HOME: output,
    PLAYWRIGHT_BROWSERS_PATH: join(homedir(), "Library/Caches/ms-playwright"),
    NO_COLOR: "1",
  };
  let log,
    ok = true;
  try {
    log = execFileSync("/usr/bin/sandbox-exec", ["-p", sandbox(dir, output, node, driver), node, ...args], {
      cwd: dir,
      env,
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
      timeout: 85000,
      killSignal: "SIGKILL",
      input: JSON.stringify(request),
      maxBuffer: 1024 * 1024,
    });
  } catch (error) {
    ok = false;
    log = String(error.stdout ?? "") + "\n" + String(error.stderr || error.code || "probe_failed");
  }
  const files = readdirSync(output);
  const video = files.some((x) => x.endsWith(".webm"));
  const image = files.includes("page.png") && ok;
  const record = { id, kind, ok, video, image };
  writeFileSync(join(config.output, id + ".json"), JSON.stringify({ ...record, request, log: log.slice(-16000) }), {
    mode: 0o600,
    flag: "wx",
  });
  const content = [{ type: "text", text: JSON.stringify({ ...record, log: log.slice(-3600) }) }];
  if (image)
    content.push({
      type: "image",
      data: readFileSync(join(output, "page.png")).toString("base64"),
      mimeType: "image/png",
    });
  return { content, isError: !ok };
}
export function probeSummary(output) {
  const result = { unit: 0, browser: 0, video: 0, failed: 0 };
  if (!existsSync(output)) return result;
  for (const name of readdirSync(output).filter((x) => x.endsWith(".json"))) {
    const r = JSON.parse(readFileSync(join(output, name), "utf8"));
    if (r.ok) result[r.kind]++;
    else result.failed++;
    if (r.video) result.video++;
  }
  return result;
}
if (import.meta.main) {
  const config = JSON.parse(readFileSync(process.argv[2], "utf8"));
  const server = new McpServer({ name: "case-reproduction", version: "1.0.0" });
  server.registerTool(
    "unit",
    {
      description: "Run ONE tracked tests/...test.ts[x] Vitest spec in a read-only, offline checkout. Logs retained.",
      inputSchema: { spec: z.string().max(240) },
    },
    ({ spec }) => runProbe(config, { kind: "unit", spec }),
  );
  server.registerTool(
    "browser",
    {
      description:
        "Headless Chromium offline page with real project CSS, inline styles and local TypeScript/React imports. entry is TSX browser code bundled from repo root via esbuild, NO Node APIs or network. index.html scripts are removed. Mount actual modules, drive UI and await events, use console.log for findings. Screenshot and video retained. A simulated fixture is not evidence of the original incident.",
      inputSchema: {
        entry: z.string().min(1).max(16000),
        width: z.number().int().min(300).max(2000),
        height: z.number().int().min(180).max(1600),
      },
    },
    (r) => runProbe(config, { ...r, kind: "browser" }),
  );
  await server.connect(new StdioServerTransport());
}
