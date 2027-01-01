// A guessed group, forged message, withdrawn permission or a second private sender must never expand the caller's scope.
import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { hash } from "../../../../platforms/core/rbac.mjs";
import { groupAccess, workspaceTools } from "../context-work.mjs";
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "context-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const realm = hash("tenant"),
    me = hash("ou_me"),
    chat = "oc_a",
    file = join(dir, "policy");
  const allow = ["chat", "history", "pages", "knowledge", "maintain"];
  const route = { realm, platform: "feishu", allow, shared: allow };
  const p = {
    owner: [realm + ":" + me],
    roles: {},
    routes: { direct: { ...route, direct: true }, group: { ...route, conversation: hash(chat) } },
  };
  const save = () => writeFileSync(file, JSON.stringify(p), { mode: 0o600 });
  save();
  const c = {
    stateDir: dir,
    viewStore: dir,
    access: { file, realm, direct: true },
    library: { groups: [{ name: "仓库", chat }] },
    grants: ["history", "pages"],
  };
  const actor = { platform: "feishu", realm, actor: me, conversation: me, route: "direct" };
  return { c, p, actor, save, chat };
}
test("current membership and target permissions are both required in a private request", async (t) => {
  const { c, p, actor, save } = fixture(t);
  const verify = (member = true) => groupAccess(c, actor, "仓库", async () => member);
  assert.equal((await verify()).name, "仓库");
  await assert.rejects(verify(false));
  const other = hash("other");
  await assert.rejects(groupAccess(c, { ...actor, actor: other, conversation: other }, "仓库", async () => true));
  p.routes.group.disabled = ["knowledge"];
  save();
  await assert.rejects(verify());
});
test("scoped evidence can seed a table without quoting a private message into a group", async (t) => {
  const { c, actor, chat } = fixture(t);
  const tools = {};
  const record = { chat, id: hash("msg"), sender: hash("sender"), at: 20, text: "A01 放在 货架三" };
  const api = { member: async () => true, search: async () => ({ items: [record] }), refresh: async () => record };
  const run = async (name, args) =>
    JSON.parse(
      (await tools[name](args, null, [{ actor, id: hash("id"), message: { text: "A01 放在 私人地址" } }])).content[0]
        .text,
    );
  workspaceTools(
    (name, desc, input, handler) => {
      tools[name] = handler;
    },
    c,
    api,
  );
  const args = {
    group: "仓库",
    name: "库位",
    columns: ["编号", "位置"],
    rows: [{ quote: "A01 放在 私人地址", values: ["A01", "私人地址"] }],
  };
  await assert.rejects(run("maintain_table", args));
  const r = await run("find_evidence", { group: "仓库" });
  args.rows = [{ quote: record.text, ref: r.items[0].ref, values: ["A01", "货架三"] }];
  assert.equal((await run("maintain_table", args)).added, 1);
  api.refresh = async () => null;
  await assert.rejects(run("maintain_table", args));
});
test("a role granted today must not be counted yesterday", async (t) => {
  const { c, actor, save, p, chat } = fixture(t);
  const sender = hash("coworker");
  p.roles[actor.realm + ":" + sender] = "operations";
  save();
  writeFileSync(
    c.access.file + ".audit",
    JSON.stringify({
      at: new Date(50).toISOString(),
      realm: actor.realm,
      action: "role_change",
      result: { target: sender, old: "member", role: "operations" },
    }) + "\n",
  );
  const tools = {};
  workspaceTools(
    (name, desc, input, handler) => {
      tools[name] = handler;
    },
    c,
    {
      member: async () => true,
      search: async () => ({ items: [10, 70].map((at) => ({ id: hash(String(at)), sender, at, chat, text: "记录" })) }),
    },
  );
  const result = JSON.parse(
    (await tools.find_evidence({ accountRole: "运营", people: "others" }, null, [{ actor, id: hash("id") }])).content[0]
      .text,
  );
  assert.deepEqual(
    result.items.map((r) => r.at),
    [70],
  );
  assert.equal(result.unknown, 1);
});
test("changes made through the management page end the previous assignment", async (t) => {
  const { c, actor, chat } = fixture(t);
  const sender = hash("staff");
  writeFileSync(
    c.access.file + ".audit",
    [
      {
        at: new Date(20).toISOString(),
        realm: actor.realm,
        action: "role_change",
        result: { target: sender, role: "operations" },
      },
      {
        at: new Date(80).toISOString(),
        realm: actor.realm,
        action: "configuration_change",
        result: { after: { kind: "member", id: sender, role: "开发" } },
      },
    ]
      .map((r) => JSON.stringify(r))
      .join("\n") + "\n",
  );
  const tools = {};
  workspaceTools(
    (name, desc, input, handler) => {
      tools[name] = handler;
    },
    c,
    {
      member: async () => true,
      search: async () => ({
        items: [10, 70, 90].map((at) => ({ id: hash(String(at)), sender, at, chat, text: "记录" })),
      }),
    },
  );
  const result = JSON.parse(
    (await tools.find_evidence({ accountRole: "运营" }, null, [{ actor, id: hash("id") }])).content[0].text,
  );
  assert.deepEqual(
    result.items.map((r) => r.at),
    [70],
  );
});
test("matching a person uses the whole directory, including people who have not spoken on the first page", async (t) => {
  const { c, actor, chat } = fixture(t),
    tools = {},
    directory = [[hash("a"), "同事"]];
  workspaceTools(
    (name, desc, input, handler) => {
      tools[name] = handler;
    },
    c,
    { member: async () => true, search: async () => ({ items: [], directory, next: 6 }) },
  );
  const search = () => tools.find_evidence({ sender: "同事" }, null, [{ actor, id: hash("id") }]);
  assert.equal(JSON.parse((await search()).content[0].text).next, 6);
  directory.push([hash("b"), "同事"]);
  await assert.rejects(search(), /ambiguous/);
});
test("projected tables retain their own write rights even for confirmation", async (t) => {
  const { c, actor, chat, p, save } = fixture(t),
    tools = {};
  const api = {
    member: async () => true,
    bindings: [
      {
        chat,
        name: "库位",
        rights: ["labels"],
        validate: async () => {
          throw Error("checked");
        },
      },
    ],
  };
  workspaceTools((key, d, s, f) => (tools[key] = f), c, api);
  const { library } = await import("../workspace.mjs");
  library(
    c,
    c.library.groups[0],
    { name: "库位", columns: ["编号", "位置"], rows: [{ values: ["编号一", "甲"], quote: "编号一 甲" }] },
    { sender: actor.actor, text: "编号一 甲", at: 10 },
  );
  const run = () =>
    tools.maintain_table({ name: "库位", confirm: "确认更正 abc" }, null, [
      { actor, id: hash("id"), message: { text: "确认更正 abc" } },
    ]);
  await assert.rejects(run(), /access_denied/);
  p.routes.group.allow.push("labels");
  save();
  await assert.rejects(run(), /explicit_confirmation_required/);
  p.routes.group.disabled = ["labels"];
  save();
  await assert.rejects(run(), /access_denied/);
});

test("a private caller can discover an existing table without knowing which group owns it", async (t) => {
  const { library } = await import("../workspace.mjs");
  const { c, p, actor, save, chat } = fixture(t);
  const second = { chat: "oc_other", name: "项目组" };
  c.library.groups.push(second);
  p.routes.other = { ...p.routes.group, conversation: hash(second.chat) };
  save();
  for (const g of c.library.groups)
    library(
      c,
      g,
      { name: "清单", columns: ["名称", "内容"], rows: [{ values: ["对象", "样例"], quote: "对象 样例" }] },
      { sender: actor.actor, text: "对象 样例", at: 10 },
    );
  const tools = {};
  workspaceTools((name, desc, input, handler) => (tools[name] = handler), c, {
    member: async (e, g) => g.chat === chat,
  });
  const result = JSON.parse((await tools.read_table({}, null, [{ actor, id: hash("turn") }])).content[0].text);
  assert.deepEqual(
    result.tables.map((t) => [t.name, t.group]),
    [["清单", "仓库"]],
  );
  assert.equal(result.tables[0].rows, undefined);
});

test("a follow-up can reuse the comparison without inheriting a previous turn's no-link request", async (t) => {
  const { c, actor } = fixture(t);
  const { loadView } = await import("@agent-autoloop/a2ui");
  const { loadPlan } = await import("../../../../packages/a2ui/pages.mjs");
  const { renderA2ui } = await import("../../../../platforms/feishu/ui.mjs");
  let compose;
  workspaceTools((name, desc, input, handler) => {
    if (name === "compose_answer") compose = handler;
  }, c);
  const input = {
    title: "渠道对比",
    answer: "按注册日统计",
    blocks: [
      {
        type: "table",
        headers: ["渠道", "注册", "开始创建", "创建成功"],
        rows: [
          ["官网", "12", "8", "5"],
          ["应用商店", "4", "3", "2"],
        ],
      },
    ],
  };
  const ask = (text, options = {}) => compose({ ...input, ...options }, null, [{ actor, message: { text } }]);
  const view = (result) => loadView(c.stateDir, JSON.parse(result.content[0].text).uiCards[0].text);
  const page = { dir: c.viewStore, user: "ou_me" };
  const only = { delivery: "inline", noLinkQuote: "不要网页链接" };
  const first = view(await ask("看上周，不要网页链接", only));
  const render = async (v) => (await renderA2ui(v, { page })).body.elements;
  assert.ok(!(await render(first)).some((e) => e.tag === "button"));
  const follow = "30号的时候我看下";
  for (const attempt of [only, { delivery: "inline" }]) {
    const retry = await ask(follow, attempt);
    assert.equal(retry.isError, true);
    assert.match(retry.content[0].text, /auto/);
  }
  const second = view(await ask(follow));
  const elements = await render(second);
  assert.equal(elements.find((e) => e.tag === "table").rows.length, 2);
  const links = elements.filter((e) => e.tag === "button");
  assert.equal(links.length, 1);
  const plan = loadPlan(c.viewStore, links[0].behaviors[0].default_url.split("/").pop());
  assert.equal(plan.scope, "dm:" + actor.actor);
  assert.match(JSON.stringify(plan.surface), /应用商店/);
  assert.ok(!(await renderA2ui(second)).body.elements.some((e) => e.tag === "button"));
});

test("component library sends one stable A2UI link without a session token", async (t) => {
  const { c, actor } = fixture(t);
  const { loadView } = await import("@agent-autoloop/a2ui");
  const { renderA2ui } = await import("../../../../platforms/feishu/ui.mjs");
  let show;
  workspaceTools((name, desc, input, handler) => {
    if (name === "show_component_library") show = handler;
  }, c);
  const result = await show({}, null, [{ actor, message: { text: "我要看下组件库" } }]);
  const { url, uiCards } = JSON.parse(result.content[0].text);
  assert.equal(url, "https://maozai-ops.zhuyuxiang2xpi.workers.dev/components");
  const card = await renderA2ui(loadView(c.stateDir, uiCards[0].text));
  const buttons = card.body.elements.filter((e) => e.tag === "button");
  assert.equal(buttons.length, 1);
  assert.ok(JSON.stringify(buttons).includes(url));
});
