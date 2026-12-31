import { createHash } from "node:crypto";
import { MAX_MEDIA_BYTES } from "../feishu-feedback/limits.mjs";
const hash = (value) => createHash("sha256").update(value).digest("hex");
export const conversationId = (team, channel) => hash(`slack:${team}:${channel}`);
export function normalizeMessage(config, body, event) {
  if (
    body.team_id !== config.teamId ||
    !config.channelIds.includes(event.channel) ||
    !event.user ||
    event.user === config.botUserId ||
    event.bot_id ||
    !/^\d+\.\d+$/.test(event.ts || "") ||
    (event.subtype && !["file_share", "thread_broadcast"].includes(event.subtype))
  )
    return null;
  const [seconds, fraction] = event.ts.split(".");
  return {
    schema: "petwins.slack.message.v1",
    deliveryId: hash(`slack:${config.teamId}:${event.channel}:${event.ts}`),
    source: {
      platform: "slack",
      actorId: event.user,
      messageId: event.ts,
      conversationId: conversationId(config.teamId, event.channel),
      rootId: event.thread_ts || event.ts,
      threadId: event.thread_ts || "",
      createdAt: String(Number(seconds) * 1000 + Number(fraction.padEnd(3, "0").slice(0, 3))),
    },
    message: {
      type: event.files?.length ? "files" : "text",
      text: String(event.text || ""),
      content: { text: String(event.text || "") },
    },
    attachments: [],
  };
}
export async function downloadAttachments(files, token, fetchImpl = fetch) {
  const result = [];
  let total = 0;
  for (const f of files.slice(0, files.length > 10 ? 9 : 10)) {
    try {
      const url = new URL(f.url_private_download || f.url_private);
      if (
        url.protocol !== "https:" ||
        url.hostname !== "files.slack.com" ||
        url.port ||
        url.username ||
        url.password ||
        Number(f.size) > MAX_MEDIA_BYTES - total
      )
        throw Error("unsupported_attachment_url");
      const response = await fetchImpl(url, {
        headers: { authorization: `Bearer ${token}` },
        redirect: "error",
        signal: AbortSignal.timeout(30_000),
      });
      if (!response.ok) throw Error("attachment_download_failed");
      const parts = [];
      let size = 0;
      for await (const part of response.body) {
        size += part.length;
        if (size > MAX_MEDIA_BYTES - total) throw Error("attachment_too_large");
        parts.push(part);
      }
      total += size;
      result.push({
        status: "available",
        name: String(f.name || "attachment"),
        mimeType: String(f.mimetype || "application/octet-stream"),
        base64: Buffer.concat(parts).toString("base64"),
      });
    } catch {
      result.push({ status: "unavailable", reason: "slack_attachment_unavailable" });
    }
  }
  if (files.length > 10) result.push({ status: "unavailable", reason: "slack_attachments_over_limit" });
  return result;
}
