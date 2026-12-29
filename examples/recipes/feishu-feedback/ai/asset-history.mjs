import { checkedImage, MAX_IMAGE } from "./base-documents.mjs";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
const execute = promisify(execFile);
const digest = (s) => createHash("sha256").update(s).digest("hex");

// Never return execFile errors verbatim. They include private message IDs and resource keys.
function transferError(stage, e) {
  const code = e.cause?.code ?? e.code;
  const output = [e.stderr, e.stdout].join(" ");
  if (
    e.killed ||
    e.name === "TimeoutError" ||
    /^(?:ETIMEDOUT|UND_ERR_\w+_TIMEOUT)$/.test(code) ||
    /deadline exceeded|timed? ?out|超时/i.test(output)
  )
    return ["asset_" + stage + "_timeout", true];
  if ([401, 403].includes(e.status) || /\b(?:401|403|forbidden)\b|permission denied|无权限/i.test(output))
    return ["asset_" + stage + "_forbidden", false];
  const transient =
    ["ECONNRESET", "EAI_AGAIN", "ECONNREFUSED", "EPIPE", "UND_ERR_SOCKET"].includes(code) ||
    e.status === 429 ||
    (e.status >= 500 && e.status <= 599) ||
    /connection reset|\b(?:HTTP(?:\/\S+)?|status)[: ]+(?:429|5\d\d)\b/i.test(output);
  const reason = /^asset_[a-z_0-9]+$/.test(e.message)
    ? e.message
    : "asset_" + stage + (transient ? "_network" : "_failed");
  return [reason, transient];
}

async function transfer(stage, run) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await run();
    } catch (e) {
      const [reason, transient] = transferError(stage, e);
      if (!transient || attempt) throw Error(reason);
      await delay(500);
    }
  }
}

// The model never supplies chat IDs, resource keys, file paths on disk, or the sender's identity.
export function historyClient({ program, profile }) {
  async function run(args, cwd, timeout = 60000) {
    const { stdout } = await execute(program, [...args, "--as", "bot", "--profile", profile, "--json"], {
      cwd,
      timeout,
      maxBuffer: 8 * 1024 * 1024,
    });
    const result = JSON.parse(stdout);
    if (!result.data || result.ok === false) throw Error("history_unavailable");
    return result.data;
  }
  const api = (suffix, params, timeout) =>
    run(["api", "GET", "/open-apis/im/v1/messages" + suffix, "--params", JSON.stringify(params)], undefined, timeout);
  return {
    get: async (id, timeout) => (await api("/" + id, {}, timeout)).items[0],
    list: (chat, params) =>
      api("", {
        container_id_type: "chat",
        container_id: chat,
        sort_type: "ByCreateTimeDesc",
        page_size: 50,
        ...params,
      }),
    async download(item, limit = 100000000) {
      const dir = await mkdtemp(join(tmpdir(), "asset-"));
      try {
        await run(
          [
            "im",
            "+messages-resources-download",
            "--message-id",
            item.message_id,
            "--file-key",
            item.key,
            "--type",
            item.kind,
            "--output",
            "original.bin",
          ],
          dir,
          180000,
        );
        const file = join(dir, "original.bin");
        const info = await stat(file);
        if (!info.size || info.size > limit) throw Error("asset_size_out_of_range");
        return await readFile(file);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  };
}
export class AssetHistory {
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
  async readImage({ deliveryId, ref }) {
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
    const { bytes, mimeType } = checkedImage(await transfer("download", () => this.client.download(item, MAX_IMAGE)));
    return { content: [{ type: "image", mimeType, data: bytes.toString("base64") }] };
  }
  async save({ deliveryId, refs, folder }, client) {
    if (!this.current().includes(deliveryId) || !refs.length || new Set(refs).size !== refs.length)
      throw Error("invalid_history_selection");
    const files = refs.map((ref) => this.refs.get(ref));
    if (files.some((f) => !f || f.deliveryId !== deliveryId)) throw Error("history_search_required");
    const saved = [],
      failed = [];
    const store = async (file) => {
      try {
        const bytes = await transfer("download", () => this.client.download(file));
        const path = folder + "/" + file.name;
        const item = await transfer("upload", () => client.put(path, bytes));
        if (item.sha256 && (digest(bytes) !== item.sha256 || item.size !== bytes.length))
          throw Error("asset_integrity_error");
        return { item };
      } catch (e) {
        return {
          error: {
            name: file.name,
            error: /^asset_[a-z_0-9]+$/.test(e.message) ? e.message : "attachment_unavailable",
          },
        };
      }
    };
    for (let i = 0; i < files.length; i += 3) {
      const batch = await Promise.all(files.slice(i, i + 3).map(store));
      for (const r of batch)
        if (r.item) saved.push(r.item);
        else failed.push(r.error);
    }
    return { saved, failed };
  }
}
