import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, renameSync, existsSync, statSync } from "node:fs";
import { join } from "node:path";
const hash = (x) => createHash("sha256").update(x).digest("hex");
export function privateConfig(path) {
  if (!path || statSync(path).mode & 0o077) throw Error("private_slack_config_required");
  return JSON.parse(readFileSync(path, "utf8"));
}
export function slackApi(token, fetchImpl = fetch) {
  if (typeof token !== "string" || !token.startsWith("xoxb-")) throw Error("slack_bot_token_required");
  return async (method, data = {}) => {
    if (!/^[a-zA-Z]+\.[a-zA-Z]+$/.test(method)) throw Error("invalid_slack_method");
    const json = ["chat.postMessage", "chat.update"].includes(method);
    const body = json
      ? JSON.stringify(data)
      : new URLSearchParams(
          Object.entries(data)
            .filter(([, v]) => v !== undefined && v !== null)
            .map(([k, v]) => [k, typeof v === "object" ? JSON.stringify(v) : String(v)]),
        ).toString();
    const response = await fetchImpl(`https://slack.com/api/${method}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": json ? "application/json; charset=utf-8" : "application/x-www-form-urlencoded",
      },
      body,
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
    const result = await response.json();
    if (!response.ok || result.ok !== true)
      throw Object.assign(Error(`slack_${/^[a-z_]+$/.test(result.error || "") ? result.error : "api_unavailable"}`), {
        definitelyNotSent: response.status === 429 || (response.ok && result.ok === false),
      });
    return result;
  };
}
function pages(payload) {
  const result = [];
  let blocks = [],
    cells = 0;
  for (const b of payload.blocks || []) {
    const size = b.type === "table" ? b.rows.flat().reduce((n, c) => n + String(c.text || "").length, 0) : 0;
    if (blocks.length >= 40 || cells + size > 10000) {
      result.push({ ...payload, blocks });
      blocks = [];
      cells = 0;
    }
    blocks.push(b);
    cells += size;
  }
  if (blocks.length) result.push({ ...payload, blocks });
  return result.length ? result : [payload];
}
export class SlackSender {
  constructor({ stateDir, channelId, botUserId, botId, api }) {
    if (!/^U[A-Z0-9]{7,}$/.test(botUserId || "")) throw Error("slack_bot_identity_required");
    this.botUserId = botUserId;
    this.botId = botId;
    if (!/^[CG][A-Z0-9]{7,}$/.test(channelId)) throw Error("invalid_slack_channel");
    this.channel = channelId;
    this.api = api;
    this.dir = join(stateDir, "slack-deliveries");
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
  }
  async send(key, payload, ref = null) {
    const marker = hash(key),
      file = join(this.dir, marker + ".json");
    let state = existsSync(file)
      ? JSON.parse(readFileSync(file, "utf8"))
      : { channel: this.channel, botUserId: this.botUserId, parts: [] };
    if (state.channel !== this.channel || state.botUserId !== this.botUserId)
      throw Error("slack_receipt_identity_mismatch");
    if (ref && !state.parts.length) {
      const [channel, ...ids] = ref.split(":");
      if (channel !== this.channel || !ids.length || ids.some((ts) => !/^\d+\.\d+$/.test(ts)))
        throw Error("invalid_slack_receipt");
      state.parts = ids.map((ts) => ({ ts }));
    }
    const save = () => {
      const tmp = file + `.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 });
      renameSync(tmp, file);
    };
    const chunks = pages(payload);
    for (let i = 0; i < chunks.length; i++) {
      const part = state.parts[i] || {};
      const digest = hash(JSON.stringify(chunks[i]));
      if (part.ts && part.digest === digest) continue;
      if (part.sending && !part.ts) {
        let cursor;
        let found;
        for (let page = 0; page < 10; page++) {
          const history = await this.api("conversations.history", {
            channel: this.channel,
            oldest: String(part.started - 60),
            limit: 100,
            include_all_metadata: true,
            ...(cursor ? { cursor } : {}),
          });
          found = history.messages?.find(
            (m) =>
              (m.user === this.botUserId || (!m.user && this.botId && m.bot_id === this.botId)) &&
              m.metadata?.event_type === "autoloop_reply" &&
              m.metadata.event_payload?.key === marker &&
              m.metadata.event_payload?.part === i,
          );
          if (found) break;
          cursor = history.response_metadata?.next_cursor;
          if (!cursor) break;
        }
        if (!found) throw Error("slack_send_unknown");
        part.ts = found.ts;
        part.digest = part.digest || digest;
        part.sending = false;
        state.parts[i] = part;
        save();
        if (part.digest === digest) continue;
      }
      const metadata = { event_type: "autoloop_reply", event_payload: { key: marker, part: i } };
      if (!part.ts) {
        part.sending = true;
        part.started = Date.now() / 1000;
        part.digest = digest;
        state.parts[i] = part;
        save();
      }
      let sent;
      try {
        sent = await this.api(part.ts ? "chat.update" : "chat.postMessage", {
          ...chunks[i],
          channel: this.channel,
          ...(part.ts ? { ts: part.ts } : {}),
          metadata,
          parse: "none",
          link_names: false,
        });
      } catch (error) {
        if (error.definitelyNotSent && !part.ts) {
          state.parts[i] = {};
          save();
        }
        throw error;
      }
      if (!/^\d+\.\d+$/.test(sent.ts || "")) throw Error("slack_send_unconfirmed");
      state.parts[i] = { ts: sent.ts, digest };
      save();
    }
    for (let i = chunks.length; i < state.parts.length; i++)
      if (state.parts[i].ts)
        await this.api("chat.update", {
          channel: this.channel,
          ts: state.parts[i].ts,
          text: "该结果已更新。",
          blocks: [{ type: "section", text: { type: "plain_text", text: "该结果已更新。" } }],
        });
    return [this.channel, ...state.parts.map((p) => p.ts).filter(Boolean)].join(":");
  }
}
