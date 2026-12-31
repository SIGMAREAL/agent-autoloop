import { decide, policy } from "../../../platforms/core/rbac.mjs";
import { validId } from "../../../platforms/core/policy.mjs";
import { source as platformSource } from "../../../platforms/core/policy.mjs";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import { Inbox, isId } from "./intake.mjs";

const read = (path) => JSON.parse(readFileSync(path, "utf8"));
function validate(config) {
  const m = config.members;
  if (
    !validId("app", m?.appId, config.eventType) ||
    !validId("user", m.owner, config.eventType) ||
    !m.source ||
    (m.fullAccessSubjects !== undefined &&
      (!config.operationsStats?.readonlyRole ||
        !Array.isArray(m.fullAccessSubjects) ||
        !m.fullAccessSubjects.every(isId))) ||
    config.allowedConversations?.length ||
    config.newUserDrag ||
    config.rawProductionData
  )
    throw Error("invalid_member_config");
}
function member(config, subject, user) {
  if (!isId(subject)) throw Error("invalid_member_subject");
  const stateDir = join(config.stateDir, subject);
  const relayConfig = join(stateDir, "relay.json");
  const relay = user ? { appId: config.members.appId, chatIds: [], directUser: user } : read(relayConfig);
  if (
    relay.appId !== config.members.appId ||
    relay.directUser === config.members.owner ||
    !validId("user", relay.directUser, config.eventType) ||
    createHash("sha256").update(relay.directUser).digest("hex") !== subject
  )
    throw Error("unauthorized_member");
  return {
    relay,
    config: {
      ...config,
      stateDir,
      allowedConversations: [subject],
      cardNotifications: { ...config.cardNotifications, relayConfig },
    },
  };
}

// Worker context comes from the trusted dispatcher. No model-selected feedback ID or path chooses an inbox.
export function memberContext(config, path) {
  validate(config);
  if (!path || !realpathSync(path).startsWith(realpathSync(config.contextRoot) + sep))
    throw Error("invalid_member_context");
  const { events } = read(path);
  const subject = events?.[0]?.subject;
  if (
    !isId(subject) ||
    events.some(
      (e) =>
        e.source !== config.members.source ||
        e.type !== platformSource(config.eventType).eventType ||
        e.subject !== subject,
    )
  )
    throw Error("invalid_member_events");
  const scoped = member(config, subject).config;
  // A verified direct-user relay and this event's tenant-scoped subject must agree first.
  if (config.access) {
    const p = policy(config.access.file);
    const can = (op) => {
      try {
        decide(p, { ...config.access, platform: config.platform, actor: subject, conversation: subject }, op);
        return true;
      } catch {
        return false;
      }
    };
    if ((can("detail") || can("raw")) && config.operationsStats?.readonlyRole)
      return { ...scoped, newUserDrag: config.operationsStats, rawProductionData: can("raw") };
    return scoped;
  }
  if (config.members.fullAccessSubjects?.includes(subject))
    return { ...scoped, newUserDrag: config.operationsStats, rawProductionData: true };
  return scoped;
}

export class MemberInboxes {
  constructor(config) {
    validate(config);
    this.config = config;
    this.entries = new Map();
    mkdirSync(config.stateDir, { recursive: true, mode: 0o700 });
    for (const id of readdirSync(config.stateDir))
      if (isId(id) && existsSync(join(config.stateDir, id, "relay.json"))) this.open(id);
  }
  open(id, user) {
    const { relay, config } = member(this.config, id, user);
    if (this.entries.has(id)) return this.entries.get(id).inbox;
    const inbox = new Inbox(config.stateDir, config.allowedConversations);
    inbox.recoverCards();
    if (user) {
      const path = config.cardNotifications.relayConfig;
      writeFileSync(path + ".tmp", JSON.stringify(relay), { mode: 0o600 });
      renameSync(path + ".tmp", path);
    }
    this.entries.set(id, { inbox, config });
    return inbox;
  }
  accept(e) {
    const { memberUser, conversationId } = e?.source || {};
    if (!memberUser) throw Error("invalid_member_sender");
    return this.open(conversationId, memberUser).accept(e);
  }
  totals(method) {
    const totals = {};
    for (const { inbox } of this.entries.values())
      for (const [key, value] of Object.entries(inbox[method]())) totals[key] = (totals[key] || 0) + value;
    return totals;
  }
  counts() {
    return this.totals("counts");
  }
  cardCounts() {
    return this.totals("cardCounts");
  }
  close() {
    for (const { inbox } of this.entries.values()) inbox.close();
  }
}
