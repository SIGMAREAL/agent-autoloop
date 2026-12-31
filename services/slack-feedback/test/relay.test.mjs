// Prevent channel escapes, duplicate messages, and bot reply loops at the Slack boundary.
import { spawnSync } from "node:child_process";
import test from "node:test";
import assert from "node:assert/strict";
import { normalizeMessage, conversationId, downloadAttachments } from "../relay.mjs";
import { verifyDecisions } from "../../feishu-feedback/ai/completion.mjs";
import { Inbox, dispatchOne } from "../../feishu-feedback/ai/intake.mjs";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const config = { teamId: "T12345678", channelIds: ["C12345678"], botUserId: "U99999999" };
const body = { team_id: config.teamId };
const event = {
  type: "message",
  channel: "C12345678",
  user: "U12345678",
  ts: "1797500000.123456",
  text: "今天新增多少用户？",
};
test("all original human messages normalize once within the configured workspace and channel", async (t) => {
  const a = normalizeMessage(config, body, event);
  assert.equal(a.schema, "petwins.slack.message.v1");
  assert.equal(a.source.conversationId, conversationId(config.teamId, event.channel));
  assert.equal(a.source.createdAt, "1797500000123");
  assert.equal(a.message.text, event.text);
  assert.equal(a.deliveryId, normalizeMessage(config, { ...body, event_id: "other" }, event).deliveryId);
  for (const msg of [
    { ...event, bot_id: "B123" },
    { ...event, user: config.botUserId },
    { ...event, subtype: "message_changed" },
    { ...event, channel: "C76543210" },
  ])
    assert.equal(normalizeMessage(config, body, msg), null);
  assert.equal(normalizeMessage(config, { team_id: "T87654321" }, event), null);
  const dir = mkdtempSync(join(tmpdir(), "slack-inbox-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const feishu = new Inbox(join(dir, "feishu"), [a.source.conversationId]);
  assert.throws(() => feishu.accept(a), /invalid_envelope/);
  assert.throws(() => feishu.retryUnknownCards(), /receipt_reconciliation_unavailable/);
  feishu.close();
  const inbox = new Inbox(dir, [a.source.conversationId], "slack.feedback");
  assert.throws(() => inbox.accept({ ...a, schema: "petwins.feishu.message.v1" }), /invalid_envelope/);
  await assert.rejects(dispatchOne(inbox, {}), /feedback_route_mismatch/);
  t.after(() => inbox.close());
  inbox.accept(a);
  inbox.accept(a);
  const context = join(dir, "context.json");
  writeFileSync(
    context,
    JSON.stringify({ events: [{ type: "slack.feedback", detail: JSON.stringify({ deliveryId: a.deliveryId }) }] }),
  );
  const completion = { stateDir: dir, contextRoot: dir, eventType: "slack.feedback" };
  assert.throws(() => verifyDecisions(completion, context), /feedback_decision_missing/);
  const received = [];
  await dispatchOne(
    inbox,
    { hubUrl: "http://127.0.0.1:3350", sourceToken: "test", rule: "Slack 反馈", eventType: "slack.feedback" },
    async (url, opts) => {
      received.push(JSON.parse(opts.body));
      return Response.json({ event: 1, routed: ["Slack 反馈"] });
    },
  );
  assert.equal(received.length, 1);
  assert.equal(received[0].type, "slack.feedback");
  assert.equal(inbox.get(a.deliveryId).envelope.source.platform, "slack");
});
test("original file bytes are bounded and never send the bot token to arbitrary URLs or redirects", async () => {
  const a = await downloadAttachments(
    [
      {
        id: "F123",
        name: "test.png",
        mimetype: "image/png",
        url_private_download: "https://files.slack.com/files-pri/T-F/test.png",
        size: 3,
      },
    ],
    "test-token",
    async (url, options) => {
      assert.equal(options.redirect, "error");
      assert.equal(options.headers.authorization, "Bearer test-token");
      return new Response(new Uint8Array([1, 2, 3]));
    },
  );
  assert.equal(a[0].base64, "AQID");
  let calls = 0;
  const denied = await downloadAttachments(
    [{ url_private_download: "https://other.example/private", size: 3 }],
    "test-token",
    async () => {
      calls++;
    },
  );
  assert.equal(calls, 0);
  assert.equal(denied[0].status, "unavailable");
});

test("a reused database cannot reroute messages or receipts, and Slack pings always reach the agent", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "slack-route-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const msg = normalizeMessage(config, body, { ...event, text: "ping" });
  const allowed = [msg.source.conversationId];
  const old = new Inbox(dir, allowed, "slack.feedback");
  old.accept(msg);
  old.close();
  const cfg = join(dir, "config.json");
  writeFileSync(
    cfg,
    JSON.stringify({ repo: "example/app", stateDir: dir, allowedConversations: allowed, eventType: "slack.feedback" }),
    {
      mode: 0o600,
    },
  );
  const recovery = spawnSync(
    process.execPath,
    [
      "--no-warnings",
      join(import.meta.dirname, "../../feishu-feedback/ai/recover-issue.mjs"),
      "--config",
      cfg,
      "--delivery-id",
      "f".repeat(64),
    ],
    { encoding: "utf8", env: { PATH: "" } },
  );
  assert.equal(recovery.status, 1);
  assert.equal(JSON.parse(recovery.stderr).error, "unknown_feedback");

  assert.throws(() => new Inbox(dir, allowed), /feedback_state_route_mismatch/);
  assert.throws(() => new Inbox(dir, ["b".repeat(64)], "slack.feedback"), /unauthorized_conversation/);
  const inbox = new Inbox(dir, allowed, "slack.feedback");
  t.after(() => inbox.close());
  let type;
  await dispatchOne(
    inbox,
    { eventType: "slack.feedback", progress: { localPing: true }, rule: "slack", hubUrl: "http://localhost" },
    async (_, opts) => {
      type = JSON.parse(opts.body).type;
      return Response.json({ event: 1, routed: ["slack"] });
    },
  );
  assert.equal(type, "slack.feedback");
  inbox.db.prepare("UPDATE feedback SET envelope=json_set(envelope,'$.schema','petwins.feishu.message.v1')").run();
  assert.throws(() => inbox.get(msg.deliveryId), /feedback_state_route_mismatch/);
});
