import { App, LogLevel } from "@slack/bolt";
import { readFileSync, writeFileSync, renameSync, mkdirSync, existsSync, readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { Inbox, dispatchOne } from "../feishu-feedback/ai/intake.mjs";
import { notifyOne } from "../feishu-feedback/ai/notifications.mjs";
import { acquireLock } from "../feishu-feedback/src/runtime.mjs";
import { renderSlackA2ui } from "@agent-autoloop/feishu-a2ui";
import { privateConfig, slackApi, SlackSender } from "../../../plugins/slack-replies/api.mjs";
import { normalizeMessage, downloadAttachments, conversationId } from "./relay.mjs";
process.umask(0o077);
const config = privateConfig(process.argv[process.argv.indexOf("--config") + 1]);
const slack = config.slack,
  credentials = privateConfig(slack.credentialsFile);
if (
  config.allowedConversations.length !== 1 ||
  config.allowedConversations[0] !== conversationId(slack.teamId, slack.channelId)
)
  throw Error("slack_route_mismatch");
const release = acquireLock(config.stateDir),
  inbox = new Inbox(config.stateDir, config.allowedConversations);
const incoming = join(config.stateDir, "incoming");
mkdirSync(incoming, { recursive: true, mode: 0o700 });
const api = slackApi(credentials.SLACK_BOT_TOKEN),
  sender = new SlackSender({ stateDir: config.stateDir, channelId: slack.channelId, api });
const identity = await api("auth.test");
if (identity.team_id !== slack.teamId || identity.user_id !== slack.botUserId) throw Error("slack_identity_mismatch");
const source = { teamId: slack.teamId, channelIds: [slack.channelId], botUserId: slack.botUserId };
const known = (id) => {
  try {
    inbox.get(id);
    return true;
  } catch (e) {
    if (e.message !== "unknown_feedback") throw e;
    return false;
  }
};
const app = new App({
  token: credentials.SLACK_BOT_TOKEN,
  appToken: credentials.SLACK_APP_TOKEN,
  socketMode: true,
  logLevel: LogLevel.ERROR,
});
app.event("message", async ({ body, event }) => {
  const normalized = normalizeMessage(source, body, event);
  if (!normalized || known(normalized.deliveryId)) return;
  const path = join(incoming, normalized.deliveryId + ".json");
  if (existsSync(path)) return;
  const tmp = path + ".tmp";
  writeFileSync(tmp, JSON.stringify({ normalized, files: event.files || [] }), { mode: 0o600 });
  renameSync(tmp, path);
});
app.error(async () => console.log(JSON.stringify({ status: "slack_receiver_error" })));
inbox.recoverCards();
inbox.retryUnknownCards();
let busy = false,
  retryAt = 0,
  cardRetryAt = 0;
const tick = async () => {
  if (busy) return;
  busy = true;
  try {
    const file = readdirSync(incoming)
      .filter((x) => /^[a-f0-9]{64}\.json$/.test(x))
      .sort()[0];
    if (file) {
      const path = join(incoming, file),
        raw = JSON.parse(readFileSync(path, "utf8"));
      if (!known(raw.normalized.deliveryId)) {
        raw.normalized.attachments = await downloadAttachments(raw.files, credentials.SLACK_BOT_TOKEN);
        inbox.accept(raw.normalized);
      }
      unlinkSync(path);
    }
    if (Date.now() >= retryAt)
      try {
        await dispatchOne(inbox, config);
      } catch {
        retryAt = Date.now() + 30_000;
        console.log(JSON.stringify({ status: "slack_dispatch_pending" }));
      }
    if (Date.now() >= cardRetryAt)
      try {
        inbox.retryUnknownCards();
        inbox.retryRejectedCards();
        const result = await notifyOne(inbox, {
          repo: config.repo,
          renderView: renderSlackA2ui,
          sendCard: async ({ conversationId: id, payload, key }) => {
            if (id !== config.allowedConversations[0]) throw Error("slack_route_mismatch");
            return sender.send("issue:" + key, JSON.parse(payload));
          },
        });
        if (result) {
          console.log(JSON.stringify(result));
          if (result.status !== "issue_card_sent") cardRetryAt = Date.now() + 30_000;
        }
      } catch {
        cardRetryAt = Date.now() + 30_000;
        console.log(JSON.stringify({ status: "slack_issue_card_pending" }));
      }
  } catch {
    console.log(JSON.stringify({ status: "slack_intake_pending" }));
  } finally {
    busy = false;
  }
};
await app.start();
console.log(JSON.stringify({ status: "slack_receiver_started", teamId: slack.teamId, channelId: slack.channelId }));
const timer = setInterval(tick, 1000);
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  clearInterval(timer);
  await app.stop();
  while (busy) await new Promise((r) => setTimeout(r, 50));
  inbox.close();
  release();
  process.exit(0);
}
process.once("SIGTERM", stop);
process.once("SIGINT", stop);
