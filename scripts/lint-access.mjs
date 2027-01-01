// The MCP registry must not acquire an entry that bypasses the common invocation gate.
import { readFileSync, readdirSync } from "node:fs";
import { parse } from "@babel/parser";
import { coverage } from "../services/feedback/ai/quality.mjs";
import { tools } from "../platforms/core/rbac.mjs";
coverage();
const base = new URL("../services/feedback/ai/", import.meta.url);
const names = new Set();
const probes = new Set(["unit", "browser"]);
for (const file of readdirSync(base).filter((f) => f.endsWith(".mjs"))) {
  const source = readFileSync(new URL(file, base), "utf8");
  const visit = (n) => {
    if (!n || typeof n !== "object") return;
    if (n.type === "CallExpression") {
      const callee = n.callee;
      if (callee.name === "register") {
        const name = n.arguments[0]?.value;
        if (!Object.hasOwn(tools, name) || names.has(name))
          throw Error("Unregistered or duplicated tool in " + file + ": " + name);
        names.add(name);
      }
      const method = callee.property?.name || callee.property?.value;
      if (file === "bug-probe.mjs" && method === "registerTool") {
        if (!probes.delete(n.arguments[0]?.value) || n.arguments[2]?.body?.callee?.name !== "runProbe")
          throw Error("Unregistered or unguarded reproduction tool");
      } else if (
        ["registerTool", "tool"].includes(method) &&
        (file !== "mcp.mjs" || method !== "registerTool" || n.arguments[0].name !== "name")
      )
        throw Error("Direct tool registration in " + file);
    }
    for (const [k, v] of Object.entries(n)) if (k !== "loc") visit(v);
  };
  visit(parse(source, { sourceType: "module" }).program);
}
if (probes.size) throw Error("Missing reproduction tools");
for (const [file, guard] of Object.entries({
  "services/feedback/ai/mcp.mjs": "requestScope(",
  "services/feedback/ai/intake.mjs": "check(config,",
  "services/feedback/ai/consumer.mjs": "check(config,",
  "services/maozai-ops/access.mjs": "requireRight(",
  "plugins/github-pr-notify/main.ts": "jobFile(",
  "plugins/ithaca-results/main.ts": "jobFile(",
  "services/feedback/ai/bug-probe.mjs": "jobRight(config.authority,",
  "services/feedback/ai/bug-node.mjs": "jobFile(runner.config,",
  "services/feedback/ai/bug-worker.mjs": "jobFile(",
  "services/notifications/relay.mjs": "jobRight(",
  "services/notifications/creation/main.mjs": "jobFile(",
  "services/maozai-assets/worker.mjs": "assetPermission(",
})) {
  const source = readFileSync(new URL("../" + file, import.meta.url), "utf8");
  if (!source.includes(guard)) throw Error("Missing authorization gate: " + file);
}
for (const name of Object.keys(tools)) if (!names.has(name)) throw Error("Stale tool permission: " + name);
console.log("权限登记检查通过", names.size);
for (const [path, gates] of Object.entries({
  "services/feedback/ai/mcp.mjs": ["capability(name)", "maozai.dev/capability", "requestScope(", "list_integrations"],
  "services/feedback/ai/business.mjs": ["actionIndex("],
  "services/feedback/ai/services.mjs": ["resourceIndex("],
  "services/feedback/ai/incident-context.mjs": ["invokeJob("],
  "services/feedback/ai/report-archive.mjs": ["invokeJob(", "result.digest !== digest", "flush: true"],
  "services/maozai-ops/report-media.mjs": ["bucket.head(", "sha256: digest"],
  "services/maozai-ops/edge.mjs": ["mediaResponse(", "listMedia(", "inspection === true"],
})) {
  const contents = readFileSync(new URL("../" + path, import.meta.url), "utf8").replace(/\s/g, "");
  for (const gate of gates)
    if (!contents.includes(gate.replace(/\s/g, ""))) throw Error("Missing integration gate " + path + " " + gate);
}

// Local workspace imports can succeed even when a plugin's installed package is incomplete.
const core = new URL("../platforms/core/", import.meta.url);
const manifest = JSON.parse(readFileSync(new URL("package.json", core), "utf8"));
const packed = new Set(manifest.files);
for (const path of packed) {
  if (!path.endsWith(".mjs")) continue;
  const module = parse(readFileSync(new URL(path, core), "utf8"), { sourceType: "module" });
  for (const node of module.program.body) {
    const target = node.source?.value;
    if (!target?.startsWith(".")) continue;
    const url = new URL(target, new URL(path, core));
    if (!url.href.startsWith(core.href) || !packed.has(url.href.slice(core.href.length)))
      throw Error("Missing packaged dependency: " + path + " -> " + target);
  }
}
