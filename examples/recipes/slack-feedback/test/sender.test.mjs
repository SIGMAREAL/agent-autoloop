// Prevent duplicates when a Slack send succeeds but its response or Hub receipt is lost.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { SlackSender } from "../../../../plugins/slack-replies/api.mjs";
const payload = { text: "test", blocks: [{ type: "section", text: { type: "plain_text", text: "hello" } }] };
test("successful receipts survive retries and later versions update the same message", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "slack-send-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const calls = [];
  const sender = new SlackSender({
    stateDir: dir,
    channelId: "C12345678",
    botUserId: "U99999999",
    api: async (method, data) => {
      calls.push({ method, data });
      return { ok: true, ts: "1797500000.123456" };
    },
  });
  const a = await sender.send("notice-1", payload);
  assert.equal(await sender.send("notice-1", payload), a);
  assert.equal(calls.length, 1);
  await sender.send("notice-1", { ...payload, text: "updated" });
  assert.equal(calls[1].method, "chat.update");
  assert.equal(calls[1].data.ts, "1797500000.123456");
});
test("unknown sends are read back by their original metadata before any duplicate post", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "slack-unknown-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let posted;
  let posts = 0;
  const api = async (method, data) => {
    if (method === "chat.postMessage") {
      posts++;
      posted = data;
      throw Error("network");
    }
    if (method === "conversations.history")
      return { messages: [{ user: "U99999999", ts: "1797500001.123456", metadata: posted.metadata }] };
    throw Error(method);
  };
  await assert.rejects(() =>
    new SlackSender({ stateDir: dir, channelId: "C12345678", botUserId: "U99999999", api }).send("notice-2", payload),
  );
  const ref = await new SlackSender({ stateDir: dir, channelId: "C12345678", botUserId: "U99999999", api }).send(
    "notice-2",
    payload,
  );
  assert.match(ref, /1797500001/);
  assert.equal(posts, 1);
});
test("long A2UI cards paginate all blocks without exceeding Slack limits", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "slack-pages-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const pages = [];
  const s = new SlackSender({
    stateDir: dir,
    channelId: "C12345678",
    botUserId: "U99999999",
    api: async (m, d) => {
      pages.push(d);
      return { ts: `1797500000.${String(pages.length).padStart(6, "0")}` };
    },
  });
  await s.send("notice-3", {
    text: "long",
    blocks: Array.from({ length: 95 }, (_, i) => ({ type: "section", text: { type: "plain_text", text: String(i) } })),
  });
  assert.ok(pages.every((p) => p.blocks.length <= 50));
  assert.equal(pages.flatMap((p) => p.blocks).length, 95);
});

test("metadata on another author's message cannot confirm this bot's send", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "slack-author-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let posted;
  const api = async (method, data) => {
    if (method === "chat.postMessage") {
      posted = data;
      throw Error("network");
    }
    return {
      messages: [
        { user: "U11111111", ts: "1797500001.111111", metadata: posted.metadata },
        { user: "U99999999", ts: "1797500001.999999", metadata: posted.metadata },
      ],
    };
  };
  const create = () => new SlackSender({ stateDir: dir, channelId: "C12345678", botUserId: "U99999999", api });
  await assert.rejects(() => create().send("notice-4", payload));
  const ref = await create().send("notice-4", payload);
  assert.match(ref, /999999/);
  assert.doesNotMatch(ref, /111111/);
});

test("Slack read methods receive form parameters while rich message writes retain JSON", async () => {
  const { slackApi } = await import("../../../../plugins/slack-replies/api.mjs");
  const api = slackApi("xoxb-" + "test".repeat(8), async (url, options) => {
    if (url.endsWith("conversations.history")) {
      assert.match(options.headers["content-type"], /application\/x-www-form-urlencoded/);
      const form = new URLSearchParams(options.body);
      assert.equal(form.get("channel"), "C12345678");
      assert.equal(form.get("include_all_metadata"), "true");
    } else {
      assert.match(options.headers["content-type"], /application\/json/);
      assert.deepEqual(JSON.parse(options.body).blocks, payload.blocks);
    }
    return Response.json({ ok: true });
  });
  await api("conversations.history", { channel: "C12345678", include_all_metadata: true });
  await api("chat.postMessage", payload);
});
