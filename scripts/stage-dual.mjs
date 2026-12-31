// Build a private candidate bundle only. Never install, restart, write live rules or copy account credentials.
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { join, resolve, isAbsolute } from "node:path";
import { execFileSync } from "node:child_process";
import { parseRules } from "../protocol/rules.ts";
import { policy, decide } from "../platforms/core/rbac.mjs";
import { command } from "../services/feedback/ai/bridge.mjs";
const [, , file, destination] = process.argv;
if (!file || !destination) throw Error("用法 node scripts/stage-dual.mjs plan.json 全新目录");
process.umask(0o077);
const read = (f) => JSON.parse(readFileSync(f, "utf8"));
const { rules, accounts, owner, peer, source, drafts } = read(file);
command(peer);
const bundle = resolve(destination),
  data = read(rules);
if (!Object.hasOwn(accounts, owner) || ![source, drafts].every(isAbsolute)) throw Error("invalid_development_binding");
const revision = execFileSync("git", ["-C", source, "rev-parse", "--verify", "HEAD^{commit}"], {
  encoding: "utf8",
}).trim();
const wrapper = resolve(import.meta.dirname, "../services/feedback/ai/codex-wrapper.mjs");
const pending = new Map();
const output = (key, value, mode = 0o600) => {
  pending.set(key, { value: typeof value === "string" ? value : JSON.stringify(value, null, 2) + "\n", mode });
  return join(bundle, key);
};
const peerFile = output("bridge.json", peer);
const quote = (s) => "'" + s.replaceAll("'", "'\\''") + "'";
const launch = (config, remote) =>
  [
    "#!/bin/sh",
    "unset AGENT_FEEDBACK_PEER",
    "export PETWINS_FEEDBACK_AI_CONFIG=" + quote(config),
    ...(remote ? ["export AGENT_FEEDBACK_PEER=" + quote(peerFile)] : []),
    "exec " + quote(process.execPath) + " " + quote(wrapper) + ' "$@"',
    "",
  ].join("\n");
for (const [id, path] of Object.entries(accounts)) {
  const a = data.agents[id],
    next = id + "-mini";
  if (
    !/^[a-z][a-z0-9-]*$/.test(id) ||
    !isAbsolute(path) ||
    !a ||
    a.use !== "codex" ||
    a.access !== "read" ||
    a.fallback ||
    data.agents[next]
  )
    throw Error("invalid_agent_pair");
  const config = read(path);
  let ai = path;
  if (id === owner) {
    const { access } = config;
    if (!access?.direct || config.allowedConversations?.length !== 1) throw Error("owner_direct_required");
    const p = policy(access.file);
    const route = p.routes[access.route],
      actor = config.allowedConversations[0];
    if (!route?.direct || route.only !== actor) throw Error("owner_binding_required");
    route.allow = [...new Set([...route.allow, "develop"])];
    decide(p, { ...access, platform: config.platform, actor, conversation: actor }, "develop");
    output("access.json", p);
    ai = output("owner-ai.json", { ...config, development: { source, drafts, revision } });
  }
  a.program = output(id + "-book", launch(ai, false), 0o700);
  data.agents[next] = {
    ...a,
    name: a.name + " · Mac mini",
    use: "codex-bridge",
    program: output(next, launch(ai, true), 0o700),
    fallback: id,
  };
  for (const rule of data.rules.filter((r) => r.to === id)) {
    rule.to = next;
    rule.prompt =
      (rule.prompt ?? "") +
      "\n切换执行端时先通过 read_context 和 read_feedback 核实原消息与已有处理结果，需要上文时只使用本会话获授权的历史工具。已完成的操作不要再做。";
    if (id === owner)
      rule.prompt +=
        "\n仅当本人在当前私聊明确要求开发助手自身时，允许使用 develop_assistant 在隔离草稿中改代码。先 start 或接续已有草稿，按需 list、read、write，最后 check 并回复草稿编号、改动及实际检查结果。按普通问答记录 ignored。不要为这类请求创建产品 Issue。禁止执行任意命令、修改运行目录、推送、合并、发布或部署。";
  }
}
parseRules(JSON.stringify(data), Date.now(), "UTC");
output("rules.json", data);
mkdirSync(bundle, { mode: 0o700 });
for (const [key, { value, mode }] of pending) writeFileSync(join(bundle, key), value, { flag: "wx", mode });
console.log("仅生成候选配置，现有规则、权限及服务未改动。");
