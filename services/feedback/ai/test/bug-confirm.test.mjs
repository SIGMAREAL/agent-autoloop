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
import { loadView, renderA2ui } from "../../../../platforms/feishu/ui.mjs";
import { readdirSync, writeFileSync } from "node:fs";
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
  severity: 8,
  confidence: "unknown",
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
  const { confirmAction } = await import("../../../../platforms/feishu/receiver/src/bug-action.mjs");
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
test("new feedback and receipts use the same computed priority and distinguish hypotheses", async (t) => {
  const { inbox, records, tools } = fixture(t);
  const device = { state: "candidate", timeline: "准备超时", impact: "旧版写死的影响" };
  await records.prepare(
    { ...input, impact: "无法完成付款", cause: "支付回执可能未送达", confidence: "hypothesis" },
    tools,
    { device, references: [{ file: "src/ui.ts", line: 3, commit: "abcd" }] },
  );
  const draft = JSON.parse(records.next().draft);
  assert.equal(draft.impact, "无法完成付款");
  for (const answer of [undefined, { choice: "confirm", impact: "用户没说" }]) {
    const c = JSON.stringify(await confirmationCard(draft, answer, inbox.dir));
    assert.match(c, /🟡 当日排查/);
    assert.match(c, /可能原因/);
    assert.match(c, /无法完成付款/);
    assert.doesNotMatch(c, /用户没说|旧版写死/);
  }
});

test("only verified historical entries can match renamed issues, with unique repeat counts and no new vote", async (t) => {
  const { inbox } = fixture(t);
  const historyFile = join(inbox.dir, "archive.json");
  const events = ["a", "a", "b", "c"].map((person) => ({ person, at: Date.now(), kind: "report" }));
  writeFileSync(historyFile, JSON.stringify({ repo: cfg.repo, cases: [{ number: 41, events }] }));
  const records = new BugConfirmations(inbox, { ...cfg, bugGovernance: { ...cfg.bugGovernance, historyFile } });
  const tools = { readIssue: async ({ issueNumber }) => ({ number: issueNumber, title: "启动时退出" }) };
  await assert.rejects(records.prepare({ ...input, issue: 42 }, tools), /invalid_candidate/);
  await records.prepare({ ...input, severity: 1 }, tools);
  const d = JSON.parse(records.next().draft);
  assert.equal(d.priority.n, 3);
  assert.equal(d.priority.priority, "当日排查");
  assert.equal(d.priority.multiplier, 4);
  assert.equal(inbox.get(id).issueNumber, null);
});
test("a verified correlated outage can raise service urgency without assigning the individual or claiming a cause", async (t) => {
  const { records, tools } = fixture(t);
  const data = {
    ...input,
    severity: 3,
    historicalCommit: "abcdef123456",
    historicalCause: "交付任务未启动。",
    chain: "任务提交后等待交付",
    confidence: "confirmed",
    cause: "后台任务未运行可能导致未交付。",
  };
  await records.prepare(data, tools, {
    device: { state: "unknown" },
    incident: { number: 6, patches: [{ commit: data.historicalCommit }] },
    references: [{ file: "src/a.ts", line: 3, commit: "123abc" }],
    signals: [{ scope: "travel", sources: [{ affected: 5, state: "cohort", detail: "多笔逾期" }] }],
  });
  const draft = JSON.parse(records.next().draft);
  assert.equal(draft.priority.priority, "立即止损");
  assert.equal(draft.confidence, "hypothesis");
  assert.equal(draft.backendIssue, 6);
});
test("a blocked primary flow cannot fall to weekly priority when a later retry works", async (t) => {
  const { records, tools } = fixture(t);
  await records.prepare({ ...input, severity: 3, risk: "recovered" }, tools, {
    device: { state: "candidate", primaryFailure: true },
  });
  assert.equal(JSON.parse(records.next().draft).priority.priority, "当日排查");
});
test("a historical account report uses the original event window across modules, never today's device", async () => {
  const at = 1731234567890;
  const d = await resolveDevice(
    "UID: old_123456",
    {},
    async (_, request) => {
      if (!request.sql.includes(String(at)) || request.sql.includes("current_timestamp")) throw Error("wrong clock");
      return {
        complete: true,
        rows: [
          {
            person: "private-person",
            platform: "macos",
            version: "1.2.3",
            starts: 4,
            creations: 2,
            travel: 1,
            feeds: 1,
          },
        ],
      };
    },
    at,
  );
  assert.equal(d.version, "1.2.3");
  assert.match(d.timeline, /启动 4.*创建失败 2.*旅行到期 1.*加粮 1/);
  assert.doesNotMatch(JSON.stringify(d), /private-person/);
});

test("A2UI separates observed causes from a candidate or unresolved boundary", async (t) => {
  const { inbox } = fixture(t);
  const card = await confirmationCard(
    {
      ...input,
      device: { state: "unknown" },
      signals: [
        {
          sources: [
            { source: "诊断现场", state: "linked", level: "direct", detail: "系统分享服务不可用" },
            { source: "诊断现场", state: "linked", level: "boundary", detail: "主线程长任务" },
            { source: "诊断现场", state: "candidate", level: "boundary", detail: "上一进程补传" },
          ],
        },
      ],
    },
    undefined,
    inbox.dir,
  );
  const text = JSON.stringify(card);
  assert.match(text, /现场直接原因 · 系统分享服务不可用/);
  assert.match(text, /同会话现场 · 主线程长任务/);
  assert.match(text, /候选线索 · 上一进程补传/);
});

test("a pending feedback card cannot be confirmed after the group loses bug permission", async (t) => {
  const { inbox, tools, records } = fixture(t);
  await records.prepare(input, tools);
  records.sent(id, "om_card");
  const file = join(inbox.dir, "access"),
    realm = "1".repeat(64),
    platform = "feishu";
  const restricted = new BugConfirmations(inbox, { ...cfg, platform, access: { file, realm, route: "bugs" } });
  const bugs = { platform, realm, conversation: cid, allow: ["bugs"], shared: ["bugs"], disabled: ["bugs"] };
  const save = () =>
    writeFileSync(file, JSON.stringify({ owner: [realm + ":" + id], roles: {}, routes: { bugs } }), { mode: 0o600 });
  save();
  assert.equal(restricted.answer("om_card", "ou_sender", "confirm"), false);
  bugs.disabled = [];
  save();
  assert.equal(restricted.answer("om_card", "ou_sender", "confirm"), true);
});
test("live bug intake queues one new redacted issue without uploading raw chat artifacts", async (t) => {
  const { inbox, tools, calls } = fixture(t);
  const { watchDecisions } = await import("../bug-events.mjs");
  const { readInbox } = await import("../bug-inbox.mjs");
  const { enqueue } = await import("../bug-delivery.mjs");
  const c = {
    ...cfg,
    stateDir: inbox.dir,
    bugGovernance: {
      mode: "review",
      live: true,
      changeRule: "changes",
      since: 1,
      delivery: { reviewer: "owner", rule: "repair", include: [], since: 2 },
    },
    github: tools.github,
    multiIssue: true,
  };
  const live = new FeedbackTools(inbox, c);
  const events = [];
  const emit = watchDecisions(inbox.db, c, async (_, key) => events.push(key.at(-1)));
  const input = { deliveryId: id, title: "bug(app): 礼物打不开", body: "打开礼物显示未知错误" };
  await assert.rejects(
    live.createIssue({ ...input, attachments: [{ deliveryId: id, index: 0 }] }),
    /redaction_required/,
  );
  await live.createIssue(input);
  await live.createIssue(input);
  await emit();
  await emit();
  assert.deepEqual(calls, ["POST"]);
  assert.deepEqual(events, [41]);
  const sent = [];
  await enqueue({
    c,
    rows: [{ number: 41, created: true }],
    events: readInbox(c, 1),
    state: new Map(),
    dispatch: async (_, number) => sent.push(number),
  });
  assert.deepEqual(sent, [41]);
});

test("the bug group pins the AI-selected repository for writes, replays and same-number reports", async (t) => {
  const { inbox } = fixture(t);
  const { readInbox } = await import("../bug-inbox.mjs");
  const areas = { backend: "org/server" };
  const c = {
    ...cfg,
    stateDir: inbox.dir,
    issueRoutes: areas,
    bugGovernance: {
      base: "master",
      repositories: {
        "org/app": { id: 11, owner: 3, base: "master" },
        "org/server": { id: 12, owner: 3, base: "main" },
      },
    },
  };
  const calls = [];
  const live = new FeedbackTools(inbox, {
    ...c,
    github: async (m, p) => {
      calls.push(p);
      if (p === "repos/org/server")
        return { id: 12, full_name: "org/server", owner: { id: 3 }, default_branch: "main", has_issues: true };
      return m === "GET" ? [] : { number: 41 };
    },
  });
  const other = "b".repeat(64);
  inbox.accept({
    ...inbox.get(id).envelope,
    deliveryId: other,
    source: { ...inbox.get(id).envelope.source, messageId: "om_new" },
  });
  const item = { deliveryId: other, title: "bug(服务): 接口返回错误", body: "复现" };
  await assert.rejects(live.findIssues({ deliveryId: other, area: "unknown" }));
  await live.findIssues({ deliveryId: other, area: "backend" });
  await assert.rejects(live.findIssues({ deliveryId: other, area: "product" }));
  await live.createIssue(item);
  assert.equal(calls.at(-1), "repos/org/server/issues");
  assert.equal(readInbox(c)[0].repo, "org/server");
});
