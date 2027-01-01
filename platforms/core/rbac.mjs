import { createHash } from "node:crypto";
import {
  readFileSync,
  lstatSync,
  writeFileSync,
  appendFileSync,
  renameSync,
  unlinkSync,
  openSync,
  closeSync,
} from "node:fs";
export const hash = (v) => createHash("sha256").update(v).digest("hex");
export const realm = (platform, tenant, app) => hash(JSON.stringify([platform, tenant, app]));
const valid = (v) => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
function deny() {
  throw Error("access_denied");
}
export const roles = {
  member: "普通成员",
  operations: "运营",
  developer: "开发",
  admin: "管理员",
  superadmin: "超级管理员",
};
const member = ["chat", "self"];
const ops = ["statistics", "invite", "labels", "pages"];
const dev = ["issues", "pulls", "bugs"];
const admin = ["business", "roles", "audit", "jobs", "configuration"];
const analytics = ["posthog_analytics"];
const managers = ["posthog_detail", "posthog_cohorts", "posthog_membership", "posthog_targets", "posthog_reports"];
const restricted = [
  "posthog_properties",
  "posthog_rollouts",
  "posthog_experiments",
  "posthog_errors",
  "posthog_replay",
  "knowledge",
  "maintain",
  "raw",
  "detail",
  "review",
  "develop",
  "assets",
  "provision",
  "documents",
  "history",
  "sheets",
  "media",
  "notify",
  "receive",
];
const all = [...member, ...ops, ...dev, ...admin, ...analytics, ...managers, ...restricted];
const rights = {
  member,
  operations: [...member, ...ops, ...analytics],
  developer: [...member, ...dev, ...analytics],
  admin: [...member, ...ops, ...dev, ...admin, ...analytics, ...managers],
  superadmin: all,
};
import { jobs, internal } from "./integrations.mjs";
export { tools } from "./integrations.mjs";
export function principal(c, s) {
  const { route, realm, direct } = c.access;
  const actor = direct ? s.conversationId : s.actorKey || (c.slack && s.actorId ? hash(s.actorId) : null);
  if (!valid(actor) || !valid(s.conversationId) || !valid(realm)) deny();
  return { platform: c.platform, route, realm, actor, conversation: s.conversationId };
}
function roleOf(p, id) {
  if (p.owner.includes(id)) return "superadmin";
  const role = p.roles[id] ?? "member";
  if (role === "superadmin" || !Object.hasOwn(roles, role)) deny();
  return role;
}
export function decide(p, r, operation) {
  const scope = p.routes[r.route];
  if (
    !Object.hasOwn(p.routes, r.route) ||
    !scope ||
    !valid(r.actor) ||
    !valid(r.realm) ||
    !valid(r.conversation) ||
    r.realm !== scope.realm ||
    scope.platform !== r.platform ||
    (scope.direct ? r.conversation !== r.actor : scope.conversation !== r.conversation) ||
    (scope.only && scope.only !== r.actor) ||
    scope.exclude === r.actor ||
    !all.includes(operation) ||
    !scope.allow.includes(operation) ||
    scope.disabled?.includes(operation) ||
    scope.denies?.[r.actor]?.includes(operation)
  )
    deny();
  const id = r.realm + ":" + r.actor,
    role = roleOf(p, id);
  if (operation === "develop" && (!scope.direct || role !== "superadmin")) deny();
  if (
    !rights[role].includes(operation) &&
    !scope.shared?.includes(operation) &&
    !scope.grants?.[r.actor]?.includes(operation)
  )
    deny();
  return { role, id };
}
export function changeRole(p, r, target, role) {
  const by = decide(p, r, "roles"),
    id = r.realm + ":" + target,
    old = roleOf(p, id);
  if (
    !p.routes[r.route].direct ||
    !valid(target) ||
    target === r.actor ||
    !Object.hasOwn(roles, role) ||
    role === "superadmin" ||
    old === "superadmin" ||
    (by.role !== "superadmin" && (role === "admin" || old === "admin"))
  )
    deny();
  p.roles[id] = role;
  return { old, role, target };
}
export function policy(path) {
  const s = lstatSync(path);
  if (!s.isFile() || s.mode & 0o077 || s.uid !== process.getuid()) deny();
  const p = JSON.parse(readFileSync(path, "utf8"));
  if (
    !Array.isArray(p.owner) ||
    !p.owner.length ||
    new Set(p.owner.map((v) => v.split(":")[0])).size !== p.owner.length ||
    !p.owner.every((v) => /^[a-f0-9]{64}:[a-f0-9]{64}$/.test(v))
  )
    deny();
  return p;
}
function audit(file, r, action, result) {
  appendFileSync(
    file + ".audit",
    JSON.stringify({
      at: new Date().toISOString(),
      actor: r.actor,
      realm: r.realm,
      route: r.route,
      scope: r.conversation,
      action,
      result,
    }) + "\n",
    { mode: 0o600 },
  );
}
export function requireRight(file, r, action) {
  try {
    const v = decide(policy(file), r, action);
    audit(file, r, action, "allow");
    return v;
  } catch {
    audit(file, r, action, "deny");
    deny();
  }
}
export function updatePolicy(file, r, action, mutate, publish) {
  requireRight(file, r, action);
  const lock = file + ".lock",
    fd = openSync(lock, "wx", 0o600);
  let staged = false;
  try {
    const before = policy(file),
      after = structuredClone(before);
    decide(before, r, action);
    const change = mutate(after);
    writeFileSync(file + ".new", JSON.stringify(after, null, 2), { mode: 0o600, flag: "wx" });
    staged = true;
    audit(file, r, action + "_pending", change);
    publish?.(before, after);
    renameSync(file + ".new", file);
    staged = false;
    audit(file, r, action === "roles" ? "role_change" : action + "_change", change);
    return change;
  } catch (e) {
    audit(file, r, action + "_failed", "denied_or_failed");
    throw e;
  } finally {
    closeSync(fd);
    unlinkSync(lock);
    if (staged) unlinkSync(file + ".new");
  }
}
export function assign(file, r, target, role, publish) {
  return updatePolicy(file, r, "roles", (p) => changeRole(p, r, target, role), publish);
}

// The creator and job are pinned in operator-owned files, never parameters of AI calls.
export function jobRight(binding, job, operation) {
  if (!binding || binding.job !== job || jobs[job]?.right !== operation) deny();
  const { file } = binding,
    p = policy(file);
  const task = Object.hasOwn(p.jobs, job) && p.jobs[job];
  if (!task?.enabled || !task.actions.includes(operation)) deny();
  requireRight(file, task.creator, "jobs");
  return requireRight(file, task.creator, operation);
}
export function jobFile(path, name, action) {
  const config = JSON.parse(readFileSync(path, "utf8"));
  jobRight(config.authority, name, action);
}

export async function invokeJob(binding, id, ref, operation) {
  const job = internal[id];
  if (!job) deny();
  jobRight(binding, job, jobs[job].right);
  let status = "failed";
  try {
    const result = await operation();
    status = result?.state ?? (result && result.length !== 0 ? "matched" : "missing");
    return result;
  } finally {
    appendFileSync(
      binding.file + ".audit",
      JSON.stringify({
        at: new Date().toISOString(),
        action: "capability_result",
        job,
        ref,
        capability: id,
        result: status,
      }) + "\n",
      { mode: 0o600 },
    );
  }
}
