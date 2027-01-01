// Stage from either the original single routes or the previous SSH pairs. Never modify the live home.
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { resolve, join, isAbsolute } from "node:path";
import { parseRules } from "../protocol/rules.ts";
import { privateSocket, settings } from "../services/feedback/ai/pool-protocol.mjs";

const [, , plan, destination] = process.argv;
if (!plan || !destination) throw Error("用法 node scripts/stage-pool.mjs plan.json 全新目录");
process.umask(0o077);
const { worker, socket, accounts, rules } = settings(plan);
privateSocket(socket);
const bundle = resolve(destination);
const data = JSON.parse(readFileSync(rules, "utf8"));
const wrapper = resolve(import.meta.dirname, "../services/feedback/ai/codex-wrapper.mjs");
const quote = (s) => "'" + s.replaceAll("'", "'\\''") + "'";
const programs = new Map();
if (!Object.keys(accounts).length) throw Error("missing_routes");
for (const [id, path] of Object.entries(accounts)) {
  const a = data.agents[id],
    alias = id + "-mini",
    old = data.agents[alias];
  if (
    !/^[a-z][a-z0-9-]*$/.test(id) ||
    !isAbsolute(path) ||
    !a ||
    a.use !== "codex" ||
    a.access !== "read" ||
    a.fallback ||
    (old && (old.use !== "codex-bridge" || old.fallback !== id || old.access !== "read" || old.worker !== a.worker))
  )
    throw Error("invalid_agent_pair");
  settings(path);
  const program = join(bundle, id);
  programs.set(
    program,
    [
      "#!/bin/sh",
      "export PETWINS_FEEDBACK_AI_CONFIG=" + quote(path),
      "export AGENT_FEEDBACK_PEER=" + quote(join(bundle, "pool.json")),
      "exec " + quote(process.execPath) + " " + quote(wrapper) + ' "$@"',
      "",
    ].join("\n"),
  );
  data.agents[id] = { ...a, worker, use: "codex-bridge", program };
  if (old) {
    for (const rule of data.rules) if (rule.to === alias) rule.to = id;
    delete data.agents[alias];
  }
}
parseRules(JSON.stringify(data), Date.now(), "UTC");
mkdirSync(bundle, { mode: 0o700 });
for (const [path, program] of programs) writeFileSync(path, program, { flag: "wx", mode: 0o700 });
for (const [name, doc] of Object.entries({ "pool.json": { socket }, "rules.json": data }))
  writeFileSync(join(bundle, name), JSON.stringify(doc, null, 2) + "\n", { flag: "wx", mode: 0o600 });
console.log("已生成候选配置，未安装或切换服务。");
