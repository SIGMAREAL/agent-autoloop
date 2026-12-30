// A rehearsal must not write an issue, attribute a report to the operator, or accept another operator's click.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { Inbox } from "../intake.mjs";
import { FeedbackTools } from "../tools.mjs";
import { digest } from "../governance.mjs";
import { loadView, renderA2ui } from "../../../../../plugins/feishu-replies/ui.mjs";
import { readdirSync } from "node:fs";
import { BugConfirmations, confirmationCard, resolveDevice } from "../bug-confirm.mjs";
const chat = "oc_example",
  cid = createHash("sha256").update(chat).digest("hex"),
  id = "a".repeat(64);
const cfg = {
  repo: "org/app",
  allowedConversations: [cid],
  bugGovernance: { target: chat, live: false, confirmation: { transport: "form", preview: true } },
};
const input = {
  deliveryId: id,
  title: "背包打开礼物失败",
  summary: "打开礼物后屏幕提示未知错误",
  module: "背包",
  impact: "无法打开礼物领取奖励。",
  issue: 41,
};
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "bug-confirm-"));
  const inbox = new Inbox(dir, [cid]);
  t.after(() => {
    inbox.close();
    rmSync(dir, { recursive: true, force: true });
  });
  inbox.accept({
    schema: "petwins.feishu.message.v1",
    deliveryId: id,
    source: {
      messageId: "om_in",
      conversationId: cid,
      reporterKey: digest([cid, "ou_sender"]),
      createdAt: "1700000000000",
    },
    message: { type: "text", text: "有人反馈礼物打不开" },
    attachments: [],
  });
  inbox.searched(id);
  const records = new BugConfirmations(inbox, cfg);
  const calls = [];
  const tools = new FeedbackTools(inbox, {
    ...cfg,
    github: async (method) => {
      calls.push(method);
      return { number: 41, title: "bug(app): 礼物打不开", state: "open" };
    },
  });
  return { records, tools, inbox, calls };
}
test("confirmation mode refuses direct issue writes and repeat counting even if the agent asks", async (t) => {
  const { tools, calls } = fixture(t);
  await assert.rejects(
    tools.createIssue({ deliveryId: id, title: "bug(app): 故障", body: "见截图" }),
    /confirmation_required/,
  );
  await assert.rejects(
    tools.decide({ deliveryId: id, decision: "duplicate", issueNumber: 41, reason: "BUG:report" }),
    /confirmation_required/,
  );
  assert.deepEqual(calls, []);
});
test("a draft has an immutable sender, one decision, an in-place update and no governance issue", async (t) => {
  const { records, inbox, tools, calls } = fixture(t);
  await assert.rejects(records.prepare({ ...input, summary: "邮箱 user@example.org" }, tools));
  await records.prepare(input, tools);
  await records.prepare(input, tools);
  const row = records.next();
  assert.equal(row.id, id);
  const draft = JSON.parse(row.draft);
  const payload = await confirmationCard(draft, undefined, inbox.dir);
  assert.match(JSON.stringify(payload), /未匹配/);
  assert.doesNotMatch(JSON.stringify(payload), /ou_sender/);
  records.sent(id, "om_card");
  assert.equal(records.answer("om_other", "ou_sender", "confirm"), false);
  assert.equal(records.answer("om_card", "ou_other", "confirm"), false);
  assert.equal(records.answer("om_card", "ou_sender", "confirm"), true);
  assert.equal(records.answer("om_card", "ou_sender", "cancel"), false);
  assert.equal(records.next().ref, "om_card");
  assert.equal(inbox.get(id).issueNumber, null);
  assert.equal(inbox.get(id).decision, "draft");
  assert.deepEqual(calls, ["GET"]);
});
test("an invitation can be shared; ambiguous identities never assign the operator or a device", async () => {
  let n = 0;
  const query = async () => {
    n++;
    return { rows: [{ person: "a" }, { person: "b" }] };
  };
  assert.equal((await resolveDevice("礼物打不开", {}, query)).state, "unknown");
  assert.equal(n, 0);
  assert.equal((await resolveDevice("邀请码 ABCD1234", {}, query)).state, "ambiguous");
  assert.equal(n, 1);
});
test("the native form binds the current app, actor and message and stores one optional correction", async (t) => {
  const { confirmAction } = await import("../../src/bug-action.mjs");
  const { records, tools, inbox } = fixture(t);
  const config = { appId: "cli_app", dedicatedGroups: [{ chatId: chat }] };
  const c = { ...cfg, bugGovernance: { ...cfg.bugGovernance, confirmation: { transport: "form", preview: true } } };
  const flow = new BugConfirmations(inbox, c);
  await flow.prepare({ ...input, impact: "待核实" }, tools);
  const card = await confirmationCard(JSON.parse(flow.next().draft), undefined, inbox.dir);
  assert.equal(card.body.elements.at(-1).tag, "form");
  records.sent(id, "om_live");
  const event = {
    app_id: "cli_app",
    event_id: "event",
    operator: { open_id: "ou_sender" },
    context: { open_chat_id: chat, open_message_id: "om_live" },
    action: {
      name: "ops_bug_confirm",
      tag: "button",
      form_value: { impact: "no", relation: "different", note: "另一个入口" },
    },
  };
  const forward = async (e) => {
    if (!records.answer(e.ref, e.actor, e.choice, e.info)) throw Error("rejected");
  };
  assert.deepEqual(await confirmAction({ ...event, app_id: "other" }, config, forward), {});
  assert.equal((await confirmAction(event, config, forward)).toast.type, "success");
  assert.equal((await confirmAction(event, config, forward)).toast.type, "error");
  const result = JSON.parse(records.next().outcome);
  assert.equal(result.note, "另一个入口");
  assert.equal(result.relation, "不同问题");
  assert.equal(result.impact, "当时无法完成这一步");
});
test("operators see only native form controls, never a reaction fallback", async (t) => {
  const { inbox } = fixture(t);
  const payload = await confirmationCard(
    {
      ...input,
      device: { state: "candidate", environment: "macOS", timeline: "等待超时" },
      cause: "进度层未退出",
      next: "查首帧",
      transport: "reactions",
    },
    undefined,
    inbox.dir,
  );
  assert.equal(payload.body.elements.at(-1).tag, "form");
  assert.match(JSON.stringify(payload), /进度层未退出/);
  assert.doesNotMatch(JSON.stringify(payload), /表情/);
});

test("long technical findings stay behind one disclosure and never truncate the similar issue", async (t) => {
  const { inbox } = fixture(t);
  const cause = "桌面确认超时。".repeat(30),
    next = "排查监听。".repeat(40);
  const d = {
    ...input,
    cause,
    next,
    device: { state: "candidate", environment: "macos · 0.1.116", timeline: "本地创建成功 · 180 秒" },
  };
  for (const answer of [undefined, { choice: "confirm", relation: "同一次反馈", note: "补充".repeat(99) }]) {
    const { body } = await confirmationCard(d, answer, inbox.dir);
    const details = body.elements.find((x) => x.tag === "collapsible_panel");
    assert.ok(details && !details.expanded);
    assert.ok(JSON.stringify(details).includes(cause) && JSON.stringify(details).includes(next));
    const visible = JSON.stringify(body.elements.filter((x) => x !== details));
    assert.match(visible, /#41/);
    assert.match(visible, /匹配到 1 次接回记录/);
    assert.equal(visible.includes("确认提交"), !answer);
    if (answer) assert.ok(visible.includes(answer.note));
  }
});

test("an operator receives a bound A2UI form with verified sign-in evidence, no raw identifiers or arbitrary actions", async (t) => {
  const { inbox } = fixture(t);
  const card = await confirmationCard(
    {
      ...input,
      device: {
        state: "candidate",
        person: "private-id",
        login: "微信",
        loginAt: "2026-12-16 00:22",
        bound: "微信",
        environment: "macos · 27.0.1 · 0.1.116 · website",
        timeline: "超时",
      },
    },
    undefined,
    inbox.dir,
  );
  const ref = "a2ui:" + readdirSync(join(inbox.dir, "a2ui"))[0].split(".")[0];
  const view = loadView(inbox.dir, ref);
  const { components } = view.messages[0].createSurface;
  for (const kind of ["ChoicePicker", "TextField", "Modal", "Button", "Row"])
    assert.ok(components.some((x) => x.component === kind));
  assert.doesNotMatch(JSON.stringify(view), /private-id|plain_text|select_static/);
  assert.ok(card.body.elements.some((e) => e.tag === "column_set"));
  assert.match(JSON.stringify(card), /微信/);
  await assert.rejects(renderA2ui(view));
  const form = {
    name: "ops_bug",
    fields: ["note", "impact", "relation"],
    actions: ["ops_bug_confirm", "ops_bug_cancel"],
  };
  components.find((x) => x.action?.event).action.event.name = "other_action";
  await assert.rejects(renderA2ui(view, { form }), /unsupported_a2ui_action/);
});

test("observable consequences appear before confirmation and survive an old unknown answer", async (t) => {
  const { inbox, records, tools } = fixture(t);
  await assert.rejects(records.prepare({ ...input, impact: "用户没说" }, tools));
  await records.prepare(input, tools);
  const draft = JSON.parse(records.next().draft);
  for (const answer of [null, { choice: "confirm", impact: "用户没说" }]) {
    const card = await confirmationCard(draft, answer, inbox.dir);
    const text = JSON.stringify(card);
    assert.match(text, /影响 · 无法打开礼物领取奖励/);
    assert.doesNotMatch(text, /用户没说|还能继续|这一步能完成|"name":"impact"/);
  }
});
test("a missing operator answer cannot erase evidence of a blocked step", async (t) => {
  const { inbox, records, tools } = fixture(t);
  const device = { state: "candidate", impact: "接回中断，用户当时无法在桌面使用新宠物。" };
  await records.prepare({ ...input, impact: "待核实" }, tools, { device });
  const draft = JSON.parse(records.next().draft);
  assert.equal(draft.impact, device.impact);
  const card = await confirmationCard(
    { ...draft, impact: undefined },
    { choice: "confirm", impact: "用户没说" },
    inbox.dir,
  );
  assert.match(JSON.stringify(card), /影响 · 接回中断/);
  assert.doesNotMatch(JSON.stringify(card), /用户没说/);
});
