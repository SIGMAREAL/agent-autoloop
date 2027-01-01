import { SocketModeReceiver, LogLevel } from "@slack/bolt";
import { writeFileSync, renameSync, mkdirSync, existsSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { renderSlackA2ui } from "./ui.mjs";
import { privateConfig, slackApi, SlackSender } from "./api.mjs";
import { normalizeMessage, downloadAttachments, conversationId } from "./relay.mjs";
import { nextIncoming } from "./queue.mjs";
export async function connect(config, { known, accept }) {
  const slack = config.slack,
    credentials = privateConfig(slack.credentialsFile);
  if (
    config.eventType !== "slack.feedback" ||
    config.allowedConversations.length !== 1 ||
    config.allowedConversations[0] !== conversationId(slack.teamId, slack.channelId)
  )
    throw Error("slack_route_mismatch");
  const incoming = join(config.stateDir, "incoming");
  mkdirSync(incoming, { recursive: true, mode: 0o700 });
  const api = slackApi(credentials.SLACK_BOT_TOKEN);
  const identity = await api("auth.test");
  if (identity.team_id !== slack.teamId || identity.user_id !== slack.botUserId) throw Error("slack_identity_mismatch");
  const sender = new SlackSender({
    stateDir: config.stateDir,
    channelId: slack.channelId,
    botUserId: identity.user_id,
    botId: identity.bot_id,
    api,
  });
  const source = { teamId: slack.teamId, channelIds: [slack.channelId], botUserId: slack.botUserId };
  // Bolt App acknowledges Events API messages before listener middleware. Own the receiver acknowledgement here.
  const app = new SocketModeReceiver({
    appToken: credentials.SLACK_APP_TOKEN,
    logLevel: LogLevel.ERROR,
    processEventErrorHandler: async () => {
      console.log(JSON.stringify({ status: "slack_receiver_error" }));
      return false;
    },
  });
  app.init({
    async processEvent({ body, ack }) {
      if (body.event?.type === "message") {
        const event = body.event;
        const normalized = normalizeMessage(source, body, event);
        if (normalized && !known(normalized.deliveryId)) {
          const path = join(incoming, normalized.deliveryId + ".json");
          if (!existsSync(path)) {
            const tmp = path + ".tmp";
            writeFileSync(tmp, JSON.stringify({ normalized, files: event.files || [] }), { mode: 0o600 });
            renameSync(tmp, path);
          }
        }
        await globalThis.autoloopPersist?.();
      }
      await ack();
    },
  });
  await app.start();
  console.log(JSON.stringify({ status: "slack_receiver_started" }));
  return {
    stop: () => app.stop(),
    renderView: renderSlackA2ui,
    sendCard: async ({ conversationId: id, payload, key }) => {
      if (id !== config.allowedConversations[0]) throw Error("slack_route_mismatch");
      return sender.send("issue:" + key, JSON.parse(payload));
    },
    async receive() {
      const raw = nextIncoming(incoming);
      if (raw) {
        if (!known(raw.normalized.deliveryId)) {
          raw.normalized.attachments = await downloadAttachments(raw.files, credentials.SLACK_BOT_TOKEN);
          accept(raw.normalized);
        }
        await globalThis.autoloopPersist?.();
        unlinkSync(raw.path);
      }
    },
  };
}
