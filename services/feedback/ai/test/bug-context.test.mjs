// Prevent cross-user context leaks, stale device attribution, and misrouting short natural reports.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Inbox } from "../intake.mjs";
import { FeedbackTools } from "../tools.mjs";
import { statusRequest } from "../bug-question.mjs";
const chat = "a".repeat(64),
  other = "b".repeat(64),
  actor = "c".repeat(64);
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "bug-intake-")),
    historyFile = join(dir, "history.json");
  const inbox = new Inbox(dir, [chat, other]);
  t.after(() => {
    inbox.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const config = { repo: "org/repo", bugGovernance: { historyFile } };
  writeFileSync(
    historyFile,
    JSON.stringify({
      repo: config.repo,
      cases: [
        { number: 12, title: "礼物打开失败", events: [{ kind: "report" }, { kind: "followup" }] },
        { number: 13, title: "窗口白底", events: [] },
      ],
    }),
  );
  const tools = new FeedbackTools(inbox, config);
  let i = 0;
  function add(text, source = {}, attachments = []) {
    const deliveryId = String(++i).repeat(64);
    inbox.accept({
      schema: "petwins.feishu.message.v1",
      deliveryId,
      source: {
        conversationId: chat,
        reporterKey: actor,
        messageId: "om_" + i,
        createdAt: String(1700000000000 + i * 1000),
        ...source,
      },
      message: { type: "text", text },
      attachments,
    });
    return deliveryId;
  }
  const read = (id) => JSON.parse(tools.readFeedback({ deliveryId: id }).content[0].text);
  return { add, read, historyFile };
}
test("nearby material stays in the same group and reporter, old replies require an explicit link", (t) => {
  const { add, read } = fixture(t);
  const old = add("previous", { createdAt: "1699998000000" });
  add("wrong group", { conversationId: other });
  add("wrong actor", { reporterKey: other });
  add("unknown", { reporterKey: null });
  const photo = add("", {}, [{ status: "available", name: "private.png", mimeType: "image/png", base64: "aGk=" }]);
  const now = read(add("礼物打开失败"));
  assert.deepEqual(
    now.bugContext.related.map((r) => r.deliveryId),
    [photo],
  );
  assert.deepEqual(now.bugContext.related[0].media, ["image/png"]);
  assert.ok(!JSON.stringify(now).includes(actor));
  assert.ok(!JSON.stringify(now).includes("private.png"));
  const reply = read(add("补图", { parentId: "om_1" }));
  assert.equal(reply.bugContext.related[0].deliveryId, old);
  assert.equal(read(add("新问题", { reporterKey: null })).bugContext.related.length, 0);
});
test("history contributes candidates only, never personal text or a mandatory dependency", (t) => {
  const { add, read, historyFile } = fixture(t);
  const id = add("打开背包礼物打开失败");
  assert.deepEqual(read(id).bugContext.candidates, [{ number: 12, title: "礼物打开失败" }]);
  rmSync(historyFile);
  assert.equal(read(id).bugContext.candidates.length, 0);
});
test("a symptom describing status is still a bug report", () => {
  assert.equal(statusRequest({ message: { type: "text", text: "Bug，查看进度时闪退" } }), null);
});
