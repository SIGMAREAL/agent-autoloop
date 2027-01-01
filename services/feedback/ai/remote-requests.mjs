import { capture } from "../../../platforms/core/review-feed.mjs";
import { hash } from "../../../platforms/core/rbac.mjs";

export const historyTools = new Set([
  "search_chat_history",
  "read_history_image",
  "save_history_assets",
  "import_chat_sheet",
]);

// Each OAuth grant has its own inbox. Model-supplied text is untrusted evidence, never a confirmation.
export function remoteRequests(register, z, inbox, remote, config) {
  register(
    "open_request",
    "Start a private request for feedback, document links or attachments. For corrections or dissatisfaction, capture the concrete symptom even if the user did not ask for a ticket. Remove names, codes and credentials first. Analyze what failed, use find_issues in the responsible area, link duplicates and file only verified defects. Do not file just for tone. Use one stable unique key per user request, reuse on retry. Provide only user-shared content. For linked private chat history use historyId instead of deliveryId.",
    {
      key: z.string().regex(/^[a-zA-Z0-9_-]{8,128}$/),
      text: z.string().min(1).max(50000),
      attachments: z
        .array(
          z.object({
            name: z
              .string()
              .min(1)
              .max(128)
              .regex(/^[^/\\\x00-\x1f]+$/),
            mimeType: z.string().max(100),
            base64: z.string().max(11200000),
          }),
        )
        .max(10)
        .default([]),
    },
    async ({ key, text, attachments }, _, events) => {
      const actor = events[0].actor;
      const deliveryId = hash(JSON.stringify([remote.family, key]));
      inbox.accept({
        schema: inbox.schema,
        deliveryId,
        source: { conversationId: actor.actor, messageId: deliveryId },
        message: { type: "text", text },
        attachments: attachments.map((a) => ({ ...a, status: "available" })),
      });
      if (config?.reviewHook)
        await capture(config, {
          event: "receive",
          id: deliveryId,
          oauthInbox: hash(remote.subject + remote.family),
          thread: hash(JSON.stringify([remote.family, remote.thread || null])),
        });
      return { content: [{ type: "text", text: JSON.stringify({ deliveryId, historyId: remote.historyId }) }] };
    },
    false,
    false,
  );
}
