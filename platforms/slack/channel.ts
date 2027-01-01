import { capture } from "@agent-autoloop/platform-core/review-feed";
import { checkChannel } from "@agent-autoloop/platform-core";
import { privateConfig, slackApi, SlackSender } from "./api.mjs";
import { renderSlackA2ui } from "./ui.mjs";
import { loadView, messageView } from "@agent-autoloop/a2ui";
type Card = {
  id: number;
  version: number;
  kind: string;
  state: string;
  rule?: string;
  title: string;
  text: string;
  ref: string | null;
  result?: string | null;
};
type Context = {
  options: Record<string, unknown>;
  signal: AbortSignal;
  log: (text: string) => void;
  hub: {
    nextCard: (wait: number) => Promise<{ card: Card | null }>;
    delivered: (id: number, version: number, ref: string | null) => Promise<unknown>;
    failed: (id: number, version: number, error: string) => Promise<unknown>;
  };
};
export default async function channel({ options, hub, signal, log }: Context) {
  const c = privateConfig(String(options.config)),
    credentials = privateConfig(c.slack.credentialsFile);
  checkChannel(c, "slack");
  const api = slackApi(credentials.SLACK_BOT_TOKEN);
  const identity = await api("auth.test");
  if (identity.team_id !== c.slack.teamId || identity.user_id !== c.slack.botUserId)
    throw Error("slack_identity_mismatch");
  const sender = new SlackSender({
    stateDir: c.stateDir,
    channelId: c.slack.channelId,
    botUserId: identity.user_id,
    botId: identity.bot_id,
    api,
  });
  while (!signal.aborted) {
    const { card } = await hub.nextCard(50);
    if (!card) continue;
    try {
      if (card.rule !== c.rule || card.kind !== "notice" || !["open", "closed"].includes(card.state))
        throw Error("slack_reply_rule_mismatch");
      const text =
        card.state === "closed" && card.result ? `处理结果：${card.result}\n\n原通知：${card.text}` : card.text;
      const view = text.startsWith("a2ui:") ? loadView(c.stateDir, text) : messageView(card.title, text);
      const ref = await sender.send(`notice:${card.id}`, await renderSlackA2ui(view), card.ref);
      void capture(c, {
        event: "send",
        card: card.id,
        version: card.version,
        text: card.result || card.text,
        title: card.title,
        result: "ok",
      });
      await hub.delivered(card.id, card.version, ref);
    } catch (error) {
      log(`reply card ${card.id}: ${String(error).slice(-160)}`);
      void capture(c, {
        event: "send",
        card: card.id,
        version: card.version,
        text: card.result || card.text,
        title: card.title,
        result: "failed",
        error: String(error),
      });
      await hub.failed(card.id, card.version, String(error).slice(-160));
    }
  }
}
