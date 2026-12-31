import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { destination } from "./live.mjs";
import { renderA2ui } from "./ui.mjs";

const hash = (value) => createHash("sha256").update(value).digest("hex");
export function readRelay(path) {
  if (!path || statSync(path).mode & 0o077) throw Error("private_relay_config_required");
  return JSON.parse(readFileSync(path, "utf8"));
}

export function privateNotices(config, pin, request = fetch) {
  const { appId, appSecret, directChat, allowedConversations: allowed } = config;
  const [flag, user] = destination(config);
  if (
    !appId ||
    !appSecret ||
    flag !== "--user-id" ||
    !/^oc_[a-zA-Z0-9_]+$/.test(directChat) ||
    !Array.isArray(allowed) ||
    allowed.length !== 1 ||
    allowed[0] !== hash(user) ||
    pin !== hash(appId + "\0" + user)
  )
    throw Error("invalid_private_binding");

  async function api(path, method, body, token) {
    const response = await request("https://open.feishu.cn/open-apis/" + path, {
      method,
      signal: AbortSignal.timeout(15000),
      redirect: "error",
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const result = await response.json();
    if (!response.ok || result.code !== 0) throw Error("private_delivery_rejected");
    return result;
  }
  return async ({ view, tone, key, ref }) => {
    let posting = false;
    try {
      const card = await renderA2ui(view, { tone, update: true });
      card.config.enable_forward = false;
      const content = JSON.stringify(card);
      const { tenant_access_token: token } = await api("auth/v3/tenant_access_token/internal", "POST", {
        app_id: appId,
        app_secret: appSecret,
      });
      if (!token) throw Error("missing_bot_token");
      const im = async (path, method = "GET", body) => (await api("im/v1/" + path, method, body, token)).data;
      if ((await im("chats/" + directChat)).chat_mode !== "p2p") throw Error("private_chat_required");
      if (ref) {
        if (!/^om_[\w-]+$/.test(ref)) throw Error("invalid_ref");
        const path = "messages/" + ref;
        const message = (await im(path)).items?.[0];
        if (message?.message_id !== ref || message.chat_id !== directChat) throw Error("unexpected_conversation");
        await im(path, "PATCH", { content });
        return ref;
      }
      posting = true;
      const data = await im("messages?receive_id_type=open_id", "POST", {
        receive_id: user,
        msg_type: "interactive",
        content,
        uuid: key,
      });
      if (!/^om_[\w-]+$/.test(data?.message_id) || data.chat_id !== directChat) throw Error("missing_receipt");
      return data.message_id;
    } catch {
      throw Object.assign(Error("private_delivery_failed"), { beforeSend: !posting });
    }
  };
}
