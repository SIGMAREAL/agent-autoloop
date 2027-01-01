import { join } from "node:path";
import { deny, token } from "../core/access.mjs";
export async function feishu(url, options) {
  const res = await fetch(url, { ...options, redirect: "error", signal: AbortSignal.timeout(10000) });
  return res.json();
}
export function deviceLogin(c, send = feishu, now = Date.now) {
  const pending = new Map();
  return {
    async start() {
      for (const [key, v] of pending) if (v.exp <= now()) pending.delete(key);
      if (pending.size >= 40) deny(429);
      const result = await send("https://accounts.feishu.cn/oauth/v1/device_authorization", {
        method: "POST",
        headers: { Authorization: "Basic " + Buffer.from(c.appId + ":" + c.appSecret).toString("base64") },
        body: new URLSearchParams({ client_id: c.appId, scope: "" }),
      });
      if (
        !result.device_code ||
        !result.verification_uri_complete?.startsWith("https://accounts.feishu.cn/oauth/v1/device/verify?")
      )
        deny(503);
      const handle = token(),
        interval = Math.max(result.interval || 5, 5) * 1000;
      pending.set(handle, {
        code: result.device_code,
        next: now() + interval,
        interval,
        exp: now() + Math.min(600, result.expires_in) * 1000,
      });
      return { handle, url: result.verification_uri_complete, code: result.user_code, interval };
    },
    async poll(handle) {
      const p = pending.get(handle);
      if (!p || p.exp <= now()) deny(410);
      if (now() < p.next) return null;
      p.next = Infinity;
      const data = await send("https://accounts.feishu.cn/oauth/v3/token", {
        method: "POST",
        body: new URLSearchParams({
          grant_type: "urn:ietf:params:oauth:grant-type:device_code",
          device_code: p.code,
          client_id: c.appId,
          client_secret: c.appSecret,
        }),
      });
      if (["authorization_pending", "slow_down"].includes(data.error)) {
        if (data.error === "slow_down") p.interval += 5000;
        p.next = now() + p.interval;
        return null;
      }
      pending.delete(handle);
      if (!data.access_token) deny(410);
      const profile = await send("https://open.feishu.cn/open-apis/authen/v1/user_info", {
        headers: { Authorization: "Bearer " + data.access_token },
      });
      if (profile.code !== 0 || !profile.data?.open_id || profile.data.tenant_key !== c.tenant) deny();
      return { open_id: profile.data.open_id, tenant_key: profile.data.tenant_key };
    },
  };
}
export function members(c) {
  let current;
  return async (chat, user) => {
    if (!current || current.exp < Date.now()) {
      const r = await feishu("https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ app_id: c.appId, app_secret: c.appSecret }),
      });
      if (!r.tenant_access_token) deny(503);
      current = { access: r.tenant_access_token, exp: Date.now() + (r.expire - 60) * 1000 };
    }
    let cursor = "";
    do {
      const params = new URLSearchParams({ member_id_type: "open_id", page_size: "100" });
      if (cursor) params.set("page_token", cursor);
      const res = await feishu(
        "https://open.feishu.cn/open-apis/im/v1/chats/" + encodeURIComponent(chat) + "/members?" + params,
        { headers: { Authorization: "Bearer " + current.access } },
      );
      if (res.code !== 0) deny(503);
      if (res.data.items.some((i) => !i.is_agent && i.member_id === user)) return true;
      cursor = res.data.has_more && res.data.page_token;
    } while (cursor);
    return false;
  };
}
export function userId(user, c) {
  if (!user || !c.tenant || user.tenant_key !== c.tenant || !/^ou_\w+$/.test(user.open_id)) deny();
  return user.open_id;
}
export function sessionUser(user) {
  return { open_id: user.open_id, tenant_key: user.tenant_key };
}
export function configFrom(dir, pages = {}, read) {
  const relay = read(join(dir, "enterprise.json"));
  const ai = read(join(dir, "enterprise-ops-ai.json"));
  const { appId, appSecret, chatIds, mentionGroups, memberDirect } = relay;
  const chats = [...chatIds, ...mentionGroups.groups.map((g) => g.chatId)];
  if (!chats.includes(ai.operationsDetailChatId) || !memberDirect.tenantKey) throw Error("invalid_enterprise");
  const bugs = pages.confirmations ? read(pages.confirmations) : undefined;
  const project = pages.notifications ? read(pages.notifications) : undefined;
  const pageChats = [bugs?.bugGovernance.target, project?.chatId].filter(Boolean);
  if (bugs && bugs.bugGovernance.tenantApp !== appId) throw Error("unexpected_form_tenant");
  return {
    bugs,
    pageChats,
    notificationChat: project?.chatId,
    notificationRepos: () => {
      const cfg = read(pages.notifications);
      if (!cfg.enabled || cfg.chatId !== project?.chatId) return [];
      if (!cfg.catalog) return cfg.repositories;
      const prefix = cfg.catalog.organization.toLowerCase() + "/";
      return [
        ...cfg.repositories.filter((r) => !r.toLowerCase().startsWith(prefix)),
        ...read(cfg.catalog.file).filter((r) => r.toLowerCase().startsWith(prefix)),
      ];
    },
    controlFiles: [join(dir, "enterprise-private-ai.json"), join(dir, "enterprise-members-ai.json")],
    appId,
    appSecret,
    chats,
    tenant: memberDirect.tenantKey,
    detail: ai.operationsDetailChatId,
    ai,
  };
}

// Resolve names for display only. Bind every chat to the configured app and every person to the tenant.
export async function directory(c, send = feishu) {
  const auth = await send("https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ app_id: c.appId, app_secret: c.appSecret }),
  });
  if (!auth.tenant_access_token) deny(503);
  const get = async (path) => {
    const res = await send("https://open.feishu.cn/open-apis/im/v1/chats/" + path, {
      headers: { Authorization: "Bearer " + auth.tenant_access_token },
    });
    if (res.code !== 0) deny(503);
    return res.data;
  };
  const people = new Map();
  const groups = await Promise.all(
    c.chats.map(async (id) => {
      const chat = await get(encodeURIComponent(id));
      let cursor = "";
      do {
        const params = new URLSearchParams({ member_id_type: "open_id", page_size: "100" });
        if (cursor) params.set("page_token", cursor);
        const data = await get(encodeURIComponent(id) + "/members?" + params);
        for (const i of data.items) {
          if (!i.is_agent && i.tenant_key === c.tenant && /^ou_\w+$/.test(i.member_id)) people.set(i.member_id, i.name);
        }
        cursor = data.has_more && data.page_token;
      } while (cursor);
      return { id, name: chat.name };
    }),
  );
  return { groups, members: [...people].map(([id, name]) => ({ id, name })) };
}

export function directoryConfig(t, project) {
  return {
    appId: t.appId,
    appSecret: t.appSecret,
    tenant: t.memberDirect.tenantKey,
    chats: [
      ...new Set([
        ...t.chatIds,
        ...t.mentionGroups.groups.map((g) => g.chatId),
        ...t.dedicatedGroups.map((g) => g.chatId),
        project.chatId,
      ]),
    ],
  };
}
