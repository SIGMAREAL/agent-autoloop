// Operator-side staging. No active scheduler or identity is modified here.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hash } from "../../../platforms/core/rbac.mjs";
const [home, stage, release, chat] = process.argv.slice(2);
const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const base = join(home, ".config/petwins-feedback-bot"),
  hub = join(home, ".agent-autoloop");
const dest = join(base, "review.json"),
  recipient = join(base, "enterprise-private.json"),
  rules = read(join(hub, "rules.json")),
  dm = read(recipient);
if (rules.timezone !== "Asia/Shanghai" || !dm.appId || !dm.directUser || !/^oc_\w+$/.test(chat))
  throw Error("wrong_destination");
const save = (name, value) => writeFileSync(join(stage, name), JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
save("review.json", {
  file: join(base, "access.json"),
  db: join(base, "review.sqlite"),
  recipient,
  chat,
  pin: hash(dm.appId + "\0" + dm.directUser),
  hub: join(hub, "hub.db"),
  inboxes: read(join(stage, "plan.json")).filter((x) =>
    /enterprise(?:-ops|-team|-private)?-ai\.json$|enterprise-bugs\/ai\.json$/.test(x),
  ),
});
for (const [cmd, name, hour] of [
  ["review", "助手交互复盘", 3],
  ["report", "助手复盘私报", 9],
]) {
  const id = "assistant-" + cmd;
  const baseAgent = rules.agents["pr-poll"];
  rules.agents[id] = {
    name,
    worker: baseAgent.worker,
    use: "command",
    command: [baseAgent.command[0], join(release, "services/feedback/ai/review-cli.mjs"), dest, cmd],
    timeout: 10,
    maxActive: 1,
    access: "read",
  };
  rules.rules = rules.rules.filter((r) => r.to !== id);
  rules.rules.push({
    name,
    when: { cron: "0 " + hour + " * * *" },
    to: id,
    cwd: rules.rules.find((r) => r.to === "pr-poll").cwd,
    prompt: name,
    group: "assistant-review",
    parallel: 1,
    maxActive: 1,
    tell: "never",
  });
}
save("rules.json", rules);
