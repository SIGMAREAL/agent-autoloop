import { checkedImage, MAX_IMAGE } from "../../../platforms/core/image.mjs";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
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
export class AssetHistory {
  constructor(inbox, current, client) {
    this.attachments = client.attachments(inbox, current);
    Object.assign(this, { inbox, current, client, refs: this.attachments.refs });
  }
  find(query) {
    return this.attachments.find(query);
  }
  async readImage(query) {
    const item = await this.attachments.verifyImage(query);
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
