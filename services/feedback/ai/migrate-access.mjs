// Generate a staged migration only. Verify old identities and destinations, never derive a role from display names.
import { readFileSync, writeFileSync, mkdirSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { hash, realm, decide } from "../../../platforms/core/rbac.mjs";
import assert from "node:assert/strict";
process.umask(0o077);
const [home, stage] = process.argv.slice(2);
const cfg = join(home, ".config"),
  base = join(cfg, "petwins-feedback-bot"),
  slack = join(cfg, "petwins-slack-bot"),
  plugins = join(cfg, "agent-autoloop");
const read = (f) => JSON.parse(readFileSync(f, "utf8"));
const readBase = (f) => read(join(base, f + ".json"));
const rules = read(join(home, ".agent-autoloop/rules.json"));
const transport = readBase("enterprise"),
  dm = readBase("enterprise-private"),
  members = readBase("enterprise-members-ai").members;
const setup = read(join(slack, "setup.json")),
  chat = read(join(slack, "ai.json"));
assert.ok(transport.memberDirect.tenantKey && dm.directUser && setup.ownerId && setup.appId);
assert.equal(dm.appId, transport.appId);
assert.equal(members.appId, dm.appId);
assert.equal(members.owner, dm.directUser);
assert.equal(transport.assetSetup.chatId, transport.chatIds[0]);
for (const k of ["ownerId", "teamId", "botUserId", "channelId"]) assert.equal(setup[k], chat.slack[k]);
const enterprise = realm("feishu", transport.memberDirect.tenantKey, transport.appId);
const workspace = realm("slack", setup.teamId, setup.appId);
const boss = hash(members.owner),
  privateActor = { platform: "feishu", route: "private", realm: enterprise, actor: boss, conversation: boss };
const policy = {
  owner: [enterprise + ":" + boss, workspace + ":" + hash(setup.ownerId)],
  roles: {},
  routes: {},
  operator: privateActor,
  jobs: {},
};
const file = join(base, "access.json");
const changes = new Map();
const configured = new Set([
  ...transport.chatIds,
  ...transport.mentionGroups.groups.map((g) => g.chatId),
  ...transport.dedicatedGroups.map((g) => g.chatId),
]);
const routeFiles = {
  private: "enterprise-private-ai",
  members: "enterprise-members-ai",
  ops: "enterprise-ops-ai",
  team: "enterprise-team-ai",
  group: "enterprise-ai",
  bugs: "enterprise-bugs/ai",
  slack: null,
};
for (const [route, name] of Object.entries(routeFiles)) {
  const path = name ? join(base, name + ".json") : join(slack, "ai.json");
  const c = read(path);
  const direct = ["members", "private"].includes(route);
  const r = {
    platform: c.platform,
    realm: route === "slack" ? workspace : enterprise,
    direct,
    shared: ["notify"],
    grants: {},
  };
  const source = rules.rules.find((i) => i.name === c.rule)?.when.source;
  assert.ok(source && c.platform === (name ? "feishu" : "slack"));
  if (route === "members") {
    r.exclude = boss;
    for (const subject of members.fullAccessSubjects) {
      const bound = read(join(c.stateDir, subject, "relay.json"));
      assert.equal(hash(bound.directUser), subject);
      assert.equal(bound.appId, dm.appId);
      r.grants[subject] = ["raw", "detail"];
    }
  } else if (direct) {
    assert.deepEqual(c.allowedConversations, [boss]);
    r.only = boss;
  } else {
    const ids = c.allowedConversations;
    assert.equal(ids.length, 1);
    r.conversation = ids[0];
    if (name) {
      const relay = read(c.cardNotifications.relayConfig);
      assert.equal(relay.appId, dm.appId);
      assert.equal(relay.chatIds.length, 1);
      assert.ok(configured.has(relay.chatIds[0]));
      assert.equal(hash(relay.chatIds[0]), r.conversation);
      if (c.operationsDetailChatId) {
        assert.equal(route, "ops");
        assert.equal(c.operationsDetailChatId, relay.chatIds[0]);
        r.shared.push("detail");
      }
    } else assert.equal(r.conversation, hash("slack:" + setup.teamId + ":" + setup.channelId));
  }
  for (const action of ["issues", "pulls", "media", "statistics", "history", "assets", "documents", "sheets", "pages"])
    if (c.grants.includes(action)) r.shared.push(action);
  if (c.bugGovernance) r.shared.push("bugs");
  if (c.operationsStats?.localSchoolLabels && c.operationsDetailChatId) r.shared.push("labels");
  if (c.newUserDrag && c.rawProductionData) r.shared.push("detail", "raw");
  if (route === "group") r.shared.push("provision");
  r.allow = [
    ...new Set([
      "chat",
      "self",
      ...r.shared,
      ...(direct ? ["roles", "raw", "detail"] : []),
      ...(route === "private" ? ["review", "audit", "jobs", "configuration", "bugs", "pulls"] : []),
      ...(direct ? ["invite", "business"] : []),
    ]),
  ];
  policy.routes[route] = r;
  c.access = { file, route, realm: r.realm, direct, source };
  if (direct) c.businessFile = join(base, "business.private.json");
  changes.set(path, c);
}
const pr = join(plugins, "github-pr-notify.json"),
  prTarget = read(pr);
policy.routes.development = {
  platform: "feishu",
  realm: enterprise,
  conversation: hash(prTarget.chatId),
  allow: ["pages"],
  shared: ["pages"],
};
for (const [job, path, action] of [
  ["pr", pr, "pulls"],
  ["ithaca", join(plugins, "ithaca-results.json"), "notify"],
  ["bugs", join(base, "enterprise-bugs/ai.json"), "bugs"],
  ["review", null, "review"],
  ["report", null, "notify"],
  ["creation", null, "notify"],
  ["wecom", null, "notify"],
]) {
  policy.jobs[job] = { creator: privateActor, actions: [action], enabled: true };
  if (path) changes.set(path, { ...(changes.get(path) ?? read(path)), authority: { file, job } });
}
assert.equal(decide(policy, privateActor, "roles").role, "superadmin");
assert.equal(
  decide(
    policy,
    {
      platform: "slack",
      realm: workspace,
      route: "slack",
      actor: hash(setup.ownerId),
      conversation: policy.routes.slack.conversation,
    },
    "self",
  ).role,
  "superadmin",
);
for (const [key, r] of Object.entries(policy.routes))
  console.log(key, r.allow.join(","), Object.keys(r.grants || {}).length);
changes.set(file, policy);
mkdirSync(stage, { mode: 0o700, recursive: true });
if (lstatSync(stage).mode & 0o077) throw Error("private_stage_required");
for (const [i, [path, value]] of [...changes].entries()) {
  writeFileSync(join(stage, String(i)), JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
}
writeFileSync(join(stage, "plan.json"), JSON.stringify([...changes.keys()]), { mode: 0o600 });
