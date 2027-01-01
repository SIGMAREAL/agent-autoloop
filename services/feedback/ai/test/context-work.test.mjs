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
