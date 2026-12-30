import { readFileSync, statSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { createHash } from "node:crypto";

const conversation = (id) => createHash("sha256").update(id).digest("hex");
export function messageRoutes(config, direct, createForwarder) {
  const standard = createForwarder(config.target);
  const byConversation = new Map(config.chatIds.map((id) => [conversation(id), standard]));
  if (direct) byConversation.set(conversation(direct.directUser), createForwarder(direct.target));
  const mentionOnly = new Map();
  const urls = new Set([config.target?.url, direct?.target?.url]);
  const member = config.memberDirect;
  let sendMember;
  if (member) {
    if (
      !standard ||
      !direct?.directUser ||
      !config.appId ||
      typeof member.tenantKey !== "string" ||
      !member.tenantKey.trim() ||
      !member.target?.token ||
      !/^http:\/\/127\.0\.0\.1:\d+\/feishu$/.test(member.target?.url || "") ||
      urls.has(member.target.url)
    )
      throw Error("invalid_member_route");
    urls.add(member.target.url);
    sendMember = createForwarder(member.target);
  }
  if (config.mentionGroups) {
    const { botOpenId, groups } = config.mentionGroups;
    if (!/^ou_[\w]+$/.test(botOpenId || "") || !Array.isArray(groups) || !standard)
      throw Error("invalid_mention_config");
    for (const { chatId, target } of groups) {
      if (
        !/^oc_[\w]+$/.test(chatId || "") ||
        byConversation.has(conversation(chatId)) ||
        !target?.url ||
        !target.token ||
        urls.has(target.url)
      )
        throw Error("invalid_mention_route");
      urls.add(target.url);
      mentionOnly.set(chatId, botOpenId);
      byConversation.set(conversation(chatId), createForwarder(target));
    }
  }
  const dedicated = [];
  for (const { chatId, target } of config.dedicatedGroups ?? []) {
    if (
      !standard ||
      !/^oc_[\w]+$/.test(chatId || "") ||
      byConversation.has(conversation(chatId)) ||
      !target?.token ||
      !/^http:\/\/127\.0\.0\.1:\d+\/feishu$/.test(target.url) ||
      urls.has(target.url)
    )
      throw Error("invalid_dedicated_group");
    urls.add(target.url);
    dedicated.push(chatId);
    byConversation.set(conversation(chatId), createForwarder(target));
  }
  return {
    allowedChats: [...config.chatIds, ...mentionOnly.keys(), ...dedicated],
    mentionOnly,
    dedicated,
    directUser: direct?.directUser,
    memberTenant: member && { key: member.tenantKey, appId: config.appId },
    forward: standard
      ? (envelope) => {
          const send = envelope.source.memberUser ? sendMember : byConversation.get(envelope.source.conversationId);
          if (!send) throw Error("unknown_destination");
          return send(envelope);
        }
      : null,
  };
}
export function loadConfig(path, { connectOnly = false } = {}) {
  if ((statSync(path).mode & 0o077) !== 0) throw new Error("private_config_required");
  const c = JSON.parse(readFileSync(path, "utf8"));
  if (
    !/^cli_[\w]+$/.test(c.appId || "") ||
    typeof c.appSecret !== "string" ||
    c.appSecret.length < 16 ||
    !isAbsolute(c.stateDir || "")
  )
    throw new Error("invalid_bot_config");
  if (!Array.isArray(c.chatIds) || c.chatIds.some((id) => !/^oc_[\w]+$/.test(id)))
    throw new Error("invalid_chat_allowlist");
  if (!connectOnly && !c.chatIds.length) throw new Error("chat_allowlist_required");
  return c;
}
export function acquireLock(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, "worker.lock");
  try {
    mkdirSync(path, { mode: 0o700 });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    let pid;
    try {
      pid = Number(readFileSync(join(path, "pid"), "utf8"));
    } catch {
      throw new Error("already_running_or_lock_incomplete");
    }
    if (!Number.isInteger(pid) || pid < 1) throw new Error("invalid_worker_lock");
    try {
      process.kill(pid, 0);
      throw new Error("already_running");
    } catch (e) {
      if (e.code !== "ESRCH") throw e;
    }
    rmSync(path, { recursive: true });
    mkdirSync(path, { mode: 0o700 });
  }
  writeFileSync(join(path, "pid"), String(process.pid), {
    mode: 0o600,
    flag: "wx",
  });
  return () => rmSync(path, { recursive: true, force: true });
}
