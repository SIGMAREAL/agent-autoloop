import { check } from "./authorization.mjs";
import { dispatchOne } from "./intake.mjs";
import { notifyOne } from "./notifications.mjs";
export function consumer({ inbox, config }, { sendCard, renderView }) {
  let retryAt = 0,
    cardRetryAt = 0;
  return async () => {
    if (Date.now() >= retryAt) {
      try {
        const result = await dispatchOne(inbox, config);
        if (result) console.log(JSON.stringify(result));
      } catch {
        retryAt = Date.now() + 30_000;
        console.log(JSON.stringify({ status: "dispatch_pending_retry" }));
      }
    }
    if (sendCard && Date.now() >= cardRetryAt) {
      try {
        if (inbox.platform.capabilities.includes("receipts")) {
          inbox.retryUnknownCards();
          inbox.retryRejectedCards();
        }
        const result = await notifyOne(inbox, {
          repo: config.repo,
          config,
          sendCard,
          renderView,
          guard: (source) => check(config, source, "notify"),
        });
        if (result) {
          console.log(JSON.stringify(result));
          if (result.status !== "issue_card_sent") cardRetryAt = Date.now() + 30000;
        }
      } catch {
        cardRetryAt = Date.now() + 30_000;
        console.log(JSON.stringify({ status: "issue_card_pending_retry" }));
      }
    }
  };
}
