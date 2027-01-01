import { owner } from "./issue-routes.mjs";
import { capture } from "../../../platforms/core/review-feed.mjs";
import { ghRequest } from "./tools.mjs";
import { issueCreatedView } from "@agent-autoloop/a2ui";
import { driver } from "../../../platforms/core/policy.mjs";
export async function notifyOne(
  inbox,
  {
    repo,
    config,
    guard,
    sendCard,
    getIssue = (number) => ghRequest("GET", `repos/${repo}/issues/${number}`),
    renderView,
  },
) {
  if (!sendCard) return false;
  const row = inbox.nextCard();
  if (!row) return false;
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo || "")) throw new Error("invalid_repository");
  if (inbox.db && config?.repo) repo = owner(inbox.db, config, row.feedback_id, row.action_key);
  const source = inbox.get(row.feedback_id).envelope.source;
  guard?.(source);
  const conversationId = source.conversationId;
  let payload = row.payload;
  if (!payload) {
    const issue = await getIssue(row.issue);
    if (issue.number !== row.issue || typeof issue.title !== "string") throw new Error("invalid_issue_receipt");
    payload = JSON.stringify(
      await (renderView ?? (await driver(inbox.eventType)).render)(issueCreatedView(repo, issue), {
        page: sendCard.pageFor?.(conversationId),
      }),
    );
    inbox.prepareCard(row.feedback_id, payload, row.action_key ?? null);
  }

  if (!inbox.claimCard(row.feedback_id, row.action_key ?? null)) return false;
  await globalThis.autoloopPersist?.();
  try {
    const messageId = await sendCard({
      conversationId,
      payload,
      key: `feedback-${row.issue}-${row.feedback_id.slice(0, 24)}`,
    });
    void capture(config, {
      event: "send",
      id: row.feedback_id,
      card: "issue-" + row.issue,
      text: payload,
      result: "ok",
    });
    inbox.finishCard(row.feedback_id, "sent", messageId, row.action_key ?? null);
  } catch (error) {
    void capture(config, {
      event: "send",
      id: row.feedback_id,
      card: "issue-" + row.issue,
      text: payload,
      result: "failed",
      error: String(error),
    });
    const state = error.definitelyNotSent ? "rejected" : "uncertain";
    inbox.finishCard(row.feedback_id, state, null, row.action_key ?? null);
    await globalThis.autoloopPersist?.();
    return { status: `issue_card_${state}` };
  }
  await globalThis.autoloopPersist?.();
  return { status: "issue_card_sent" };
}
