import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
const digest = (s) => createHash("sha256").update(s).digest("hex");
function checked(result) {
  if (
    !/^[A-Za-z0-9]{10,128}$/.test(result?.token) ||
    !/^https:\/\/(?:[a-z0-9-]+\.)*(?:feishu\.cn|larksuite\.com)\/sheets\/[A-Za-z0-9]{10,128}$/.test(result.url) ||
    !result.url.endsWith("/" + result.token)
  )
    throw Error("invalid_sheet_result");
  return { token: result.token, url: result.url };
}

export class Attachments {
  constructor(inbox, current, client) {
    Object.assign(this, { inbox, current, client });
    this.refs = new Map();
  }
  async anchor(deliveryId) {
    if (!this.current().includes(deliveryId)) throw Error("current_request_required");
    const { source } = this.inbox.get(deliveryId).envelope;
    if (!/^om_[\w-]+$/.test(source.messageId)) throw Error("invalid_history_anchor");
    const m = await this.client.get(source.messageId);
    if (m?.message_id === source.messageId && m.deleted) throw Error("request_recalled");
    if (
      !m ||
      m.message_id !== source.messageId ||
      m.sender?.sender_type !== "user" ||
      !/^ou_\w+$/.test(m.sender.id) ||
      !/^oc_\w+$/.test(m.chat_id) ||
      !(
        ((!m.chat_type || m.chat_type === "group") && digest(m.chat_id) === source.conversationId) ||
        ((!m.chat_type || m.chat_type === "p2p") && digest(m.sender.id) === source.conversationId)
      ) ||
      !Number.isSafeInteger(Number(m.create_time)) ||
      Number(m.create_time) <= 0 ||
      String(m.create_time) !== String(source.createdAt)
    )
      throw Error("invalid_history_anchor");
    return m;
  }
  async find({ deliveryId, hours = 24, query = "", includeText = false, offset = 0 }) {
    const m = await this.anchor(deliveryId);
    const end = Number(m.create_time),
      start = end - hours * 3600000;
    const matches = [],
      seen = new Set();
    let page_token,
      scanned = 0;
    do {
      const page = await this.client.list(m.chat_id, {
        start_time: String(Math.floor(start / 1000)),
        end_time: String(Math.floor(end / 1000) + 1),
        page_token,
      });
      for (const row of page.items || []) {
        const at = Number(row.create_time);
        if (
          row.deleted ||
          row.chat_id !== m.chat_id ||
          row.sender?.sender_type !== "user" ||
          row.sender.id !== m.sender.id ||
          !/^om_[\w-]+$/.test(row.message_id) ||
          row.message_id === m.message_id ||
          seen.has(row.message_id) ||
          !(at >= start && at <= end)
        )
          continue;
        seen.add(row.message_id);
        let content;
        try {
          content = JSON.parse(row.body.content);
        } catch {
          continue;
        }
        const time = new Date(at + 28800000).toISOString().slice(0, 19).replace("T", " ");
        if (row.msg_type === "text" && includeText) {
          const text = String(content.text || "");
          if (!/绑定素材库|(?:ma_|mb_|md_)\w{18}/.test(text) && text.toLowerCase().includes(query.toLowerCase()))
            matches.push({ time, text: text.slice(0, 500) });
          continue;
        }
        if (!["file", "media", "video", "audio", "image"].includes(row.msg_type)) continue;
        const image = row.msg_type === "image",
          key = image ? content.image_key : content.file_key;
        if (typeof key !== "string" || !/^[\w.-]+$/.test(key)) continue;
        const ref = digest(JSON.stringify([deliveryId, row.message_id, key]));
        const name = String(
          content.file_name || "附件-" + ref.slice(0, 8) + (image ? ".jpg" : row.msg_type === "media" ? ".mp4" : ""),
        ).replace(/[\\/\x00-\x1f\x7f]/g, "_");
        if (!name.toLowerCase().includes(query.toLowerCase())) continue;
        this.refs.set(ref, { deliveryId, name, message_id: row.message_id, kind: image ? "image" : "file", key });
        matches.push({ time, name, ref, kind: image ? "image" : "file" });
      }
      page_token = page.has_more ? page.page_token : undefined;
      if (page.has_more && !page_token) throw Error("history_incomplete");
    } while (page_token && ++scanned < 20);
    return {
      items: matches.slice(offset, offset + 40),
      total: matches.length,
      nextOffset: matches.length > offset + 40 ? offset + 40 : null,
      incomplete: Boolean(page_token),
    };
  }
  async verifyImage({ deliveryId, ref }) {
    const item = this.refs.get(ref);
    if (!item || item.kind !== "image" || item.deliveryId !== deliveryId) throw Error("history_image_required");
    const anchor = await this.anchor(deliveryId);
    const row = await this.client.get(item.message_id);
    if (
      !row ||
      row.deleted ||
      row.message_id !== item.message_id ||
      row.chat_id !== anchor.chat_id ||
      row.sender?.id !== anchor.sender.id ||
      row.sender?.sender_type !== "user" ||
      row.msg_type !== "image" ||
      JSON.parse(row.body.content).image_key !== item.key
    )
      throw Error("history_image_unavailable");
    return item;
  }
  async sheetSource(deliveryId, file) {
    const history = this;
    const request = async () => {
      const m = await history.anchor(deliveryId);
      if (!isDeepStrictEqual(JSON.parse(m.body.content), history.inbox.get(deliveryId).envelope.message.content))
        throw Error("sheet_request_changed");
      return m;
    };
    const verifySource = async () => {
      const [m, attachment] = await Promise.all([request(), history.client.get(file.message_id)]);
      if (
        !["text", "post"].includes(m.msg_type) ||
        !attachment ||
        attachment.deleted ||
        attachment.message_id !== file.message_id ||
        attachment.msg_type !== "file" ||
        attachment.chat_id !== m.chat_id ||
        attachment.sender?.sender_type !== "user" ||
        attachment.sender.id !== m.sender.id ||
        JSON.parse(attachment.body.content).file_key !== file.key
      )
        throw Error("invalid_sheet_source");
      return m;
    };
    const m = await verifySource();
    const conversation = history.inbox.get(deliveryId).envelope.source.conversationId;
    const privateChat = conversation === digest(m.sender.id);
    const target = privateChat ? ["openid", m.sender.id] : ["openchat", m.chat_id];
    const source = digest(JSON.stringify([conversation, m.sender.id, file.message_id, file.key]));
    return {
      source,
      privateChat,
      target,
      request,
      checked,
      async verify() {
        const current = await verifySource();
        if (current.sender.id !== m.sender.id || current.chat_id !== m.chat_id) throw Error("invalid_sheet_source");
      },
    };
  }
}
