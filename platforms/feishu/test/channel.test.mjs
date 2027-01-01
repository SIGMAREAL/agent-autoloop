// Failure modes: the production channel posts the opaque reference rather than A2UI; retries lose their stable key.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import channel, { renderReply } from "../channel.ts";
import { saveView, pullRequestViews } from "../ui.mjs";
import { Avatars } from "../avatars.mjs";

test("the send-only channel resolves a private A2UI artifact and sends bot navigation with native idempotency", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "a2ui-channel-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const result = {
    queriedAt: "2026-11-20T01:00:00Z",
    complete: true,
    total: 1,
    repositories: [
      {
        repository: "example/app",
        complete: true,
        pullRequests: [
          {
            number: 1,
            title: "PR",
            author: "alice",
            url: "https://github.com/example/app/pull/1",
            avatarUrl: "https://avatars.githubusercontent.com/u/123?s=80&v=4",
          },
        ],
      },
    ],
  };
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==",
    "base64",
  );
  const assets = new Avatars({
    stateDir: dir,
    scope: "test",
    profile: "test",
    command: [
      process.execPath,
      "-e",
      "console.log(JSON.stringify({ok:true,identity:'bot',data:{image_key:'img_v3_avatar'}}))",
      "--",
    ],
    signal: new AbortController().signal,
    fetch: async () => new Response(png, { headers: { "content-type": "image/png" } }),
  });
  assert.equal(await assets.resolve(result.repositories[0].pullRequests[0].avatarUrl), "img_v3_avatar");
  const view = pullRequestViews(result)[0],
    ref = saveView(dir, view);
  const cfg = join(dir, "config.json"),
    relay = join(dir, "relay.json"),
    capture = join(dir, "sent.json"),
    cli = join(dir, "cli.mjs");
  writeFileSync(relay, JSON.stringify({ chatIds: ["oc_test"] }));
  writeFileSync(
    cfg,
    JSON.stringify({
      stateDir: dir,
      rule: "feedback",
      cardNotifications: { enabled: true, profile: "test", relayConfig: relay, command: [process.execPath, cli] },
    }),
  );
  writeFileSync(
    cli,
    `import {writeFileSync} from 'node:fs';let s='';for await(const c of process.stdin)s+=c;writeFileSync(${JSON.stringify(capture)},JSON.stringify({args:process.argv.slice(2),card:JSON.parse(s)}));console.log(JSON.stringify({ok:true,identity:'bot',data:{message_id:'om_test'}}));`,
  );
  const card = {
    id: 12,
    version: 1,
    ref: null,
    kind: "notice",
    state: "closed",
    rule: "feedback",
    title: view.title,
    text: ref,
  };
  const controller = new AbortController();
  let next = true,
    delivered = 0;
  await channel({
    options: { config: cfg },
    signal: controller.signal,
    log: () => {},
    hub: {
      nextCard: async () => {
        if (next) {
          next = false;
          return { card };
        }
        controller.abort();
        return { card: null };
      },
      delivered: async (id, version, ref) => {
        assert.deepEqual([id, version, ref], [12, 1, "om_test"]);
        delivered++;
      },
      failed: async (_id, _v, error) => assert.fail(error),
    },
  });
  assert.equal(delivered, 1);
  const sent = JSON.parse(readFileSync(capture, "utf8"));
  assert.equal(sent.card.schema, "2.0");
  assert.ok(JSON.stringify(sent.card).includes('"img_key":"img_v3_avatar"'));
  assert.ok(sent.args.includes("feedback-reply-12"));
  assert.ok(!JSON.stringify(sent.card).includes(ref));
});

test("ordinary answers render multiple Markdown tables between their surrounding paragraphs", async () => {
  const card = await renderReply(
    {
      kind: "notice",
      state: "closed",
      rule: "feedback",
      title: "用户漏斗与留存",
      text: [
        "截至北京时间 14:25。",
        "",
        "| 环节 | 数量 | 说明 |",
        "| --- | ---: | --- |",
        "| 有效注册 | 105 | 排除测试账号 |",
        "| 有互动 | 51 | 48.6% |",
        "",
        "留存按自然日计算。",
        "",
        "留存观察日 | 满足观察期 | 当天运行",
        "--- | ---: | :---:",
        "次日 | 99 | 45（45.5%）",
        "第 7 日 | 51 | 7（13.7%）",
        "",
        "缺失字段待核实。",
      ].join("\n"),
    },
    "feedback",
  );
  assert.deepEqual(
    card.body.elements.map((e) => e.tag),
    ["div", "table", "div", "table", "div"],
  );
  const tables = card.body.elements.filter((e) => e.tag === "table");
  assert.deepEqual(
    tables[0].columns.map((c) => [c.display_name, c.data_type, c.horizontal_align]),
    [
      ["环节", "text", "left"],
      ["数量", "text", "right"],
      ["说明", "text", "left"],
    ],
  );
  assert.deepEqual(Object.values(tables[0].rows[0]), ["有效注册", "105", "排除测试账号"]);
  assert.deepEqual(Object.values(tables[1].rows[1]), ["第 7 日", "51", "7（13.7%）"]);
  assert.equal(card.body.elements[2].text.content.trim(), "留存按自然日计算。");
});

test("escaped pipes stay inside cells, while code fences and ordinary pipe text remain literal", async () => {
  const text = [
    "\x60\x60\x60md",
    "| 名称 | 数量 |",
    "| --- | --- |",
    "| 示例 | 1 |",
    "\x60\x60\x60",
    "",
    "a | b",
    "",
    "| 名称 | 数量 |",
    "| --- | --- |",
    "| 猫\\|狗 | <at id=all>2</at> |",
  ].join("\n");
  const card = await renderReply(
    { kind: "notice", state: "closed", rule: "feedback", title: "转义", text },
    "feedback",
  );
  assert.equal(card.body.elements.filter((e) => e.tag === "table").length, 1);
  assert.ok(card.body.elements[0].text.content.includes("| 示例 | 1 |"));
  assert.deepEqual(Object.values(card.body.elements[1].rows[0]), ["猫|狗", "<at id=all>2</at>"]);
  assert.ok(card.body.elements[1].columns.every((c) => c.data_type === "text"));
});

test("long tables keep every row behind native pagination and excess tables remain readable", async () => {
  const table = (n) =>
    "| 宠物 | 次数 |\n| --- | ---: |\n" + Array.from({ length: n }, (_, i) => `| 猫${i} | ${i} |`).join("\n");
  const card = await renderReply(
    {
      kind: "notice",
      state: "closed",
      rule: "feedback",
      title: "分页",
      text: Array.from({ length: 6 }, () => table(12)).join("\n\n"),
    },
    "feedback",
  );
  const tables = card.body.elements.filter((e) => e.tag === "table");
  assert.equal(tables.length, 5);
  assert.equal(tables[0].page_size, 10);
  assert.equal(tables[0].rows.length, 12);
  assert.ok(card.body.elements.at(-1).text.content.includes("宠物：猫11"));
  assert.ok(!card.body.elements.at(-1).text.content.includes("| ---"));
});

test("a rule's open failure notice reaches the group while asks and unrelated cards stay rejected", async () => {
  const notice = {
    id: 201,
    version: 1,
    ref: null,
    rule: "feedback",
    kind: "notice",
    state: "open",
    title: "处理暂时失败",
    text: "模型连接超时，稍后自动重试。",
  };
  const card = await renderReply(notice, "feedback");
  assert.ok(JSON.stringify(card).includes("模型连接超时"));
  await assert.rejects(renderReply({ ...notice, rule: "unrelated" }, "feedback"), /reply_fyi_required/);
  await assert.rejects(renderReply({ ...notice, kind: "ask" }, "feedback"), /reply_fyi_required/);
});

for (const lostAck of [false, true]) {
  test(
    lostAck
      ? "recovery patches the original warning after its send acknowledgement was lost"
      : "a recovered failure updates its existing group card instead of leaving a stale retry warning",
    async (t) => {
      const dir = mkdtempSync(join(tmpdir(), "feishu-recovery-"));
      t.after(() => rmSync(dir, { recursive: true, force: true }));
      const relay = join(dir, "relay.json"),
        config = join(dir, "config.json"),
        capture = join(dir, "sent.jsonl"),
        cli = join(dir, "cli.mjs");
      writeFileSync(relay, JSON.stringify({ chatIds: ["oc_test"] }));
      writeFileSync(
        config,
        JSON.stringify({
          stateDir: dir,
          rule: "feedback",
          cardNotifications: { enabled: true, profile: "test", relayConfig: relay, command: [process.execPath, cli] },
        }),
      );
      writeFileSync(
        cli,
        `import {appendFileSync} from 'node:fs';let s='';for await(const c of process.stdin)s+=c;appendFileSync(${JSON.stringify(capture)},JSON.stringify({args:process.argv.slice(2),body:JSON.parse(s)})+'\\n');console.log(JSON.stringify({ok:true,identity:'bot',data:{message_id:'om_warning'}}));`,
      );
      const open = {
        id: 201,
        version: 1,
        ref: null,
        kind: "notice",
        state: "open",
        title: "连接失败",
        text: "16:03 自动再试",
        rule: "feedback",
      };
      const closed = { ...open, version: 2, ref: "om_warning", state: "closed", result: "后来跑成了" };
      const queue = lostAck ? [{ ...closed, ref: null }] : [open, closed],
        stop = new AbortController();
      await channel({
        options: { config },
        signal: stop.signal,
        log: () => {},
        hub: {
          nextCard: async () => {
            if (!queue.length) stop.abort();
            return { card: queue.shift() ?? null };
          },
          delivered: async () => {},
          failed: async (_id, _v, e) => assert.fail(e),
        },
      });
      const sent = readFileSync(capture, "utf8").trim().split("\n").map(JSON.parse);
      assert.equal(sent.length, 2);
      assert.ok(sent[1].args.includes("patch"));
      assert.ok(sent[1].args.includes("om_warning"));
      assert.match(sent[1].body.content, /后来跑成了/);
    },
  );
}

test("a long comparison shows existing totals once and keeps every detail on the scoped page", async (ctx) => {
  const dir = mkdtempSync(join(tmpdir(), "reply-"));
  ctx.after(() => rmSync(dir, { recursive: true, force: true }));
  const rows = Array.from({ length: 7 }, (_, n) =>
    ["一组", "二组", "其他", "合计"].map((k, i) => `|第${n + 1}天|${k}|${i === 3 ? 4 : 2}|1|0|`),
  ).flat();
  const text = ["|日期|渠道|报名|到场|签约|", "|---|---|---|---|---|", ...rows].join("\n");
  const card = await renderReply(
    { kind: "notice", state: "closed", rule: "ops", title: "活动", text },
    "ops",
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    { dir, user: "ou_test" },
  );
  const [t, button] = card.body.elements;
  assert.equal(card.body.elements.length, 2);
  assert.equal(t.tag, "table");
  assert.equal(t.columns.length, 4);
  assert.equal(t.page_size, 7);
  assert.equal(t.rows.length, 7);
  assert.equal(t.columns[0].display_name, "日期");
  assert.ok(t.columns.slice(1).every((c) => c.horizontal_align === "right"));
  assert.equal(t.rows[0].col_0, "第1天");
  assert.equal(t.rows[0].col_1, "4");
  assert.equal(t.rows.at(-1).col_0, "第7天");
  assert.match(button.text.content, /完整.*28/);
  const id = button.behaviors[0].default_url.split("/").at(-1);
  const plan = JSON.parse(readFileSync(join(dir, id + ".json"), "utf8"));
  assert.match(plan.scope, /^dm:/);
  assert.equal(plan.surface.createSurface.dataModel.answer, text);
});
test("preview rows never replace the only copy and plain answers have no web button", async (ctx) => {
  const dir = mkdtempSync(join(tmpdir(), "reply-"));
  ctx.after(() => rmSync(dir, { recursive: true, force: true }));
  const text = ["|项目|人数|", "|---|---|", ...Array.from({ length: 18 }, (_, i) => "|A" + i + "|" + i + "|")].join(
    "\n",
  );
  const render = async (text, page) =>
    (
      await renderReply(
        { kind: "notice", state: "closed", rule: "ops", title: "查询", text },
        "ops",
        dir,
        undefined,
        undefined,
        undefined,
        undefined,
        page,
      )
    ).body.elements;
  const page = { dir, chat: "oc_test" };
  const preview = await render(text, page);
  assert.equal(preview[0].rows.length, 5);
  assert.equal(preview[0].page_size, 5);
  assert.match(preview.at(-1).text.content, /前 5 行.*18/);
  assert.equal((await render(text))[0].rows.length, 18);
  assert.deepEqual(
    (await render("共 18 人", page)).map((e) => e.tag),
    ["div"],
  );
  const { messageView } = await import("../ui.mjs");
  const view = messageView("仅卡片", text);
  view.messages[0].createSurface.dataModel.inline = true;
  const inline = await render(saveView(dir, view), page);
  assert.equal(inline.length, 1);
  assert.equal(inline[0].rows.length, 18);
});
test("explicit inline comparisons keep all values in a single page of short labelled groups", async () => {
  const rows = Array.from({ length: 7 }, (_, day) =>
    ["北", "南", "合计"].map((name, i) => [String(day + 1), name, String(i + 1), "0"]),
  ).flat();
  const { nativeTable } = await import("../tables.mjs");
  const t = nativeTable({ headers: ["周", "区", "人数", "缺席"], rows });
  assert.equal(t.page_size, 7);
  assert.equal(t.rows.length, 7);
  assert.equal(t.rows[0].col_0, "1 合计\n　北\n　南");
  assert.equal(t.rows[6].col_1, "3\n1\n2");
});
test("a wide record keeps its identity visible and all original fields", async () => {
  const text = [
    "|单号|摘要|分类|责任人|来源|备注|",
    "|---|---|---|---|---|---|",
    "|A|试运行|审核|甲|项目|逐条检查|",
  ].join("\n");
  const {
    body: {
      elements: [t],
    },
  } = await renderReply({ kind: "notice", state: "closed", rule: "ops", title: "工单", text }, "ops");
  assert.ok(t.freeze_first_column);
  assert.deepEqual(Object.values(t.rows[0]), ["A", "试运行", "审核", "甲", "项目", "逐条检查"]);
});
test("long categories retain the key, position, and every field across page boundaries", async () => {
  const text = [
    "|小组|申请|阶段|首次|变更|备注|",
    "|---|---|---|---|---|---|",
    ...Array.from({ length: 13 }, (_, i) => `|设计|A${i}|通过|昨天|今天|已记录|`),
  ].join("\n");
  const {
    body: {
      elements: [table],
    },
  } = await renderReply({ kind: "notice", state: "closed", rule: "ops", title: "记录", text }, "ops");
  assert.equal(table.columns.length, 2);
  assert.equal(table.rows.length, 13);
  assert.match(table.rows[10].col_0, /设计.*11\/13/s);
  assert.match(table.rows[10].col_1, /申请：A10.*备注：已记录/s);
});

test("inline calendar comparisons fit seven complete daily groups without losing the year or recomputing totals", async () => {
  const { nativeTable } = await import("../tables.mjs");
  const headers = ["注册日期", "渠道", "注册人数", "开始创建", "创建成功"];
  const rows = Array.from({ length: 7 }, (_, i) =>
    ["官网", "应用商店", "未知渠道", "合计"].map((label, j) => [
      `2026-12-${18 + i}`,
      label,
      String([3, 2, 1, 5][j]),
      String(j),
      String(i),
    ]),
  ).flat();
  const table = nativeTable({ headers, rows });
  assert.equal(table.rows.length, 7);
  assert.equal(table.page_size, 7);
  assert.match(table.columns[0].display_name, /2026/);
  assert.equal(table.rows[0].col_0, "12月18日 合计\n　官网\n　应用商店\n　未知渠道");
  assert.equal(table.rows[0].col_1, "5\n3\n2\n1");
  assert.equal(table.rows[6].col_2, "3\n0\n1\n2");
  assert.equal(table.rows[6].col_3, "6\n6\n6\n6");
  assert.equal(rows[0][0], "2026-12-18");
});

test("grouped days on different sides of New Year remain unambiguous", async () => {
  const { nativeTable } = await import("../tables.mjs");
  const rows = ["2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02"].flatMap((day) =>
    ["北", "南", "合计"].map((region) => [day, region, "0", "1"]),
  );
  const t = nativeTable({ headers: ["日期", "区", "人数", "次数"], rows });
  assert.equal(t.rows.length, 4);
  assert.match(t.rows[1].col_0, /2026-12-31/);
  assert.match(t.rows[2].col_0, /2027-01-01/);
});
