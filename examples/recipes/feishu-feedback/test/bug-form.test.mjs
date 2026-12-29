// A card from another chat, incomplete submission or replay must never become a second issue.
import { statusRequest } from "../ai/bug-question.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Relay, Store } from "../src/core.mjs";
import { bugForm, submitBug } from "../src/bug-form.mjs";
const c = { appId: "cli_app", dedicatedGroups: [{ chatId: "oc_bugs", bugForm: { messageId: "om_form" } }] };
const data = { steps: "打开设置", actual: "窗口不显示", impact: "blocked", env: "Mac 14", expected: "显示设置" };
const make = (form_value = data) => ({
  app_id: "cli_app",
  event_id: "evt_1",
  operator: { open_id: "ou_actor" },
  context: { open_chat_id: "oc_bugs", open_message_id: "om_form" },
  action: { tag: "button", name: "bug_submit_live_v1", form_value },
});
test("native template and server validation require the same minimum and return all gaps", () => {
  const form = bugForm().body.elements.find((x) => x.tag === "form");
  assert.deepEqual(
    form.elements.filter((x) => x.required).map((x) => x.name),
    ["steps", "actual", "impact"],
  );
  const reply = submitBug(c, make({ actual: "  " }), null);
  assert.equal(reply.toast.type, "error");
  for (const label of ["操作", "现象", "影响"]) assert.ok(reply.toast.content.includes(label));
  for (const e of [
    { ...make(), app_id: "cli_other" },
    { ...make(), operator: {} },
    { ...make(), context: { open_message_id: "om_form", open_chat_id: "oc_other" } },
    { ...make(), context: { open_message_id: "om_other", open_chat_id: "oc_bugs" } },
    make({ ...data, impact: "forged" }),
  ])
    assert.notEqual(submitBug(c, e, null)?.toast?.type, "success");
});
test("preview has no side effects, normal submissions use the existing durable dedicated inbox, with actor and delivery deduplication", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "report-"));
  const store = new Store(join(dir, "tmp.sqlite"));
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const got = [];
  const relay = new Relay({
    store,
    allowedChats: ["oc_bugs"],
    io: {
      forward: async (e) => {
        got.push(e);
        return { accepted: true, deliveryId: e.deliveryId };
      },
    },
  });
  const preview = structuredClone(c);
  preview.dedicatedGroups[0].bugForm.preview = true;
  assert.match(
    submitBug(preview, { ...make(), action: { ...make().action, name: "bug_submit_v1" } }, store).toast.content,
    /试填/,
  );
  assert.equal(store.uncached(), undefined);
  assert.equal(submitBug(c, make(), store).toast.type, "success");
  submitBug(c, make(), store);
  submitBug(c, { ...make(), event_id: "evt_again" }, store);
  await relay.tick();
  await relay.tick();
  assert.equal(got.length, 1);
  assert.match(got[0].message.text, /打开设置/);
  assert.match(got[0].message.text, /窗口不显示/);
  assert.doesNotMatch(JSON.stringify(got), /ou_actor/);
  assert.match(got[0].source.formReporter, /^[a-f0-9]{64}$/);
  const other = { ...make(), event_id: "evt_2", operator: { open_id: "ou_other" } };
  submitBug(c, other, store);
  await relay.tick();
  assert.equal(got.length, 2);
  assert.notEqual(got[0].source.formReporter, got[1].source.formReporter);
});

test("a submitted report mentioning status is never a status query", () => {
  const message = { type: "text", text: "Bug 反馈\n操作步骤：查询进度\n实际现象：状态显示不全" };
  assert.ok(statusRequest({ message }));
  assert.equal(statusRequest({ message, source: { formReporter: "a".repeat(64) } }), null);
});
test("a cached preview button cannot submit into the live queue", () => {
  let n = 0;
  const preview = bugForm({ preview: true }).body.elements.at(-1).elements.at(-1);
  const e = make();
  e.action.name = preview.name;
  submitBug(c, e, {
    receive() {
      n++;
    },
  });
  assert.equal(n, 0);
});
