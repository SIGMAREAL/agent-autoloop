// Keep private Slack identifiers, credentials and file URLs out of public GitHub Issues.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Inbox } from "../../feishu-feedback/ai/intake.mjs";
import { FeedbackTools } from "../../feishu-feedback/ai/tools.mjs";
test("Slack transport data never enters an Issue body", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "slack-private-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const id = "a".repeat(64),
    conversation = "b".repeat(64);
  const inbox = new Inbox(dir, [conversation], "slack.feedback");
  t.after(() => inbox.close());
  inbox.accept({
    schema: "petwins.slack.message.v1",
    deliveryId: id,
    source: { conversationId: conversation },
    message: { type: "text", text: "bug" },
    attachments: [],
  });
  inbox.searched(id);
  const tools = new FeedbackTools(inbox, {
    repo: "example/app",
    github: async () => {
      throw Error("should not reach GitHub");
    },
  });
  for (const body of [
    "xoxb-" + "1".repeat(12) + "-" + "2".repeat(12) + "-" + "a".repeat(24),
    "xapp-" + "1-A12345678-" + "b".repeat(24),
    "https://files.slack.com/files-pri/T12345678-F12345/test.png",
    "https://example.slack.com/archives/C12345678/p1797500000123456",
    "U12345678",
  ])
    await assert.rejects(() => tools.createIssue({ deliveryId: id, title: "example", body }), /private_data_in_issue/);
  const ordinary = new FeedbackTools(inbox, { repo: "example/app", github: async () => ({ number: 12 }) });
  const created = await ordinary.createIssue({
    deliveryId: id,
    title: "BACKGROUND GENERATION TIMESTAMP",
    body: "Background generation timestamp handling fails.",
  });
  assert.equal(created.issueNumber, 12);
});
