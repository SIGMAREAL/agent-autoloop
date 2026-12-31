import { createHash } from "node:crypto";
const hash = (s) => createHash("sha256").update(s).digest("hex");
export async function groupMembers(client, chat) {
  const members = new Set();
  let token;
  do {
    const r = await client.im.chatMembers.get({
      path: { chat_id: chat },
      params: { member_id_type: "open_id", page_size: 100, page_token: token },
    });
    if (r.code || !Array.isArray(r.data?.items) || r.data.trigger_security_conf_limit)
      throw Error("member_list_unavailable");
    for (const item of r.data.items) {
      if (!/^ou_[\w]+$/.test(item.member_id || "")) throw Error("invalid_member");
      members.add(item.member_id);
    }
    if (!r.data.has_more) break;
    if (!r.data.page_token || token === r.data.page_token) throw Error("member_list_incomplete");
    token = r.data.page_token;
  } while (token);
  return members;
}
export async function setupReply(client, id, title, text, key = id) {
  const { renderReply } = await import("../../channel.ts");
  const card = await renderReply({ rule: "asset-setup", kind: "notice", state: "closed", title, text }, "asset-setup");
  const res = await client.im.message.reply({
    path: { message_id: id },
    data: { uuid: hash("skill:" + key).slice(0, 40), msg_type: "interactive", content: JSON.stringify(card) },
  });
  if (res.code || !res.data?.message_id) throw Error("setup_reply_failed");
}
