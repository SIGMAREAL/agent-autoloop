// The MCP registry must not acquire an entry that bypasses the common invocation gate.
import { readFileSync, readdirSync } from "node:fs";
import { parse } from "@babel/parser";
import { tools } from "../platforms/core/rbac.mjs";
const base = new URL("../services/feedback/ai/", import.meta.url);
const names = new Set();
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
      if (
        ["registerTool", "tool"].includes(method) &&
        (file !== "mcp.mjs" || method !== "registerTool" || n.arguments[0].name !== "name")
      )
        throw Error("Direct tool registration in " + file);
    }
    for (const [k, v] of Object.entries(n)) if (k !== "loc") visit(v);
  };
  visit(parse(source, { sourceType: "module" }).program);
}
for (const [file, guard] of Object.entries({
  "services/feedback/ai/mcp.mjs": "requestScope(",
  "services/feedback/ai/intake.mjs": "check(config,",
  "services/feedback/ai/consumer.mjs": "check(config,",
  "services/maozai-ops/access.mjs": "requireRight(",
  "plugins/github-pr-notify/main.ts": "jobFile(",
  "plugins/ithaca-results/main.ts": "jobFile(",
  "services/feedback/ai/bug-worker.mjs": "jobFile(",
  "services/notifications/relay.mjs": "await output(",
  "services/notifications/creation/main.mjs": "await output(",
  "services/maozai-assets/worker.mjs": "assetPermission(",
})) {
  const source = readFileSync(new URL("../" + file, import.meta.url), "utf8");
  if (!source.includes(guard)) throw Error("Missing authorization gate: " + file);
}
for (const name of Object.keys(tools)) if (!names.has(name)) throw Error("Stale tool permission: " + name);
console.log("权限登记检查通过", names.size);
