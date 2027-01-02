// Neither a forwarded link, a stale revision nor a double tap can issue a second batch or grant a different right.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { hash, realm, policy } from "../../../platforms/core/rbac.mjs";
import { openControl, controlRequest, controlCard } from "../../feedback/ai/controls.mjs";
import { renderA2ui } from "../../../platforms/feishu/ui.mjs";
import { service } from "../service.mjs";
import { loadPlan } from "../../../packages/a2ui/pages.mjs";
const actor = hash("ou_test"),
  other = hash("ou_other"),
  org = realm("feishu", "corp", "cli_test");
const r = { actor, conversation: actor, realm: org, route: "private", platform: "feishu" };
function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), "control-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = dir + "/policy",
    common = {
      realm: org,
      platform: "feishu",
      direct: true,
      allow: ["pages", "invite", "configuration", "roles", "self"],
    };
  const p = {
    owner: [org + ":" + actor],
    operator: r,
    roles: {},
    routes: { private: { ...common, only: actor }, members: { ...common, exclude: actor } },
  };
  const save = () => writeFileSync(file, JSON.stringify(p), { mode: 0o600 });
  save();
  const c = { access: { file, route: "private", realm: org, direct: true }, viewStore: dir, platform: "feishu" };
  let issued = 0;
  const deps = {
    issue: async (body) => {
      issued++;
      return [{ code: "ABC01", maxUses: body.maxUses }];
    },
    directory: async () => ({ groups: [], members: [{ id: other, name: "同事" }] }),
    sync: () => {},
    usage: async (codes) => ({ rows: codes, signups: 0 }),
  };
  const open = (kind, args) => openControl(c, { actor: r, id: hash("delivery") }, kind, args, deps);
  const run = (id, edits) => controlRequest(c, r, id, edits, deps);
  return { open, run, c, p, save, dir, count: () => issued };
}
test("batch editing invalidates previous card; live result is reusable without another write", async (t) => {
  const { open, run, count, c, dir } = setup(t);
  const item = await open("invite", { count: 1, maxUses: 1, batchLabel: "学校" });
  const { id, rev } = item;
  assert.equal(loadPlan(dir, id).scope, "dm:" + actor);
  const card = await renderA2ui(controlCard(item), { page: { user: "ou_test", dir } });
  assert.ok(JSON.stringify(card).includes("学校"));
  assert.ok(JSON.stringify(card).includes("确认创建"));
  assert.ok(!JSON.stringify(card).includes("打开网页版"));
  assert.equal(count(), 0);
  await assert.rejects(controlRequest(c, { ...r, actor: other, conversation: other }, id, { op: "confirm", rev }));
  const next = await run(id, { op: "preview", rev, body: { count: 1, maxUses: 2 } });
  await assert.rejects(run(id, { op: "confirm", rev }));
  await assert.rejects(run(id, { op: "confirm", rev: next.rev, body: { count: 9 } }));
  const results = await Promise.allSettled([
    run(id, { op: "confirm", rev: next.rev }),
    run(id, { op: "confirm", rev: next.rev }),
  ]);
  assert.equal(results.filter((i) => i.status === "fulfilled").length, 1);
  assert.equal(count(), 1);
  assert.equal((await run(id)).batch.rows[0].maxUses, 2);
});
test("a pending role change uses the live directory and cannot be retargeted", async (t) => {
  const { open, run, c } = setup(t);
  const { id, rev } = await open("access", {});
  const pending = await run(id, { op: "preview", rev, body: { kind: "member", role: "operations", target: other } });
  assert.equal(pending.preview.after.role, "运营");
  assert.deepEqual(policy(c.access.file).roles, {});
  await run(id, { op: "confirm", rev: pending.rev });
  assert.equal(policy(c.access.file).roles[org + ":" + other], "operations");
});
test("revocation closes old forms and cancellation cannot be replayed", async (t) => {
  const { open, run, p, save } = setup(t);
  const { id, rev } = await open("invite", { count: 1, maxUses: 1 });
  await run(id, { op: "cancel", rev });
  await assert.rejects(run(id, { op: "confirm", rev }));
  p.routes.private.disabled = ["invite"];
  save();
  await assert.rejects(run(id));
});
test("private cards show native paginated tables with one destination and no forwarding", async (t) => {
  const { open, run, dir } = setup(t);
  const item = await open("invite", { count: 1, maxUses: 2 });
  const done = await run(item.id, { op: "confirm", rev: item.rev });
  const inspect = async (data) => {
    const result = await renderA2ui(controlCard(data), { page: { user: "ou_test", dir } });
    assert.equal(result.config.enable_forward, false);
    const blocks = result.body.elements;
    assert.equal(blocks.filter((v) => v.tag === "button").length, 1);
    return blocks.find((v) => v.tag === "table");
  };
  const table = await inspect({
    ...done,
    batch: {
      signups: 2,
      rows: Array.from({ length: 25 }, (_, i) => ({ code: "XX" + i, maxUses: 2, uses: 1, signups: i % 2 })),
    },
  });
  assert.equal(table.page_size, 6);
  assert.equal(table.rows.length, 20);
  assert.deepEqual(Object.values(table.rows[1]), ["XX1", "1 / 2", "1"]);
  assert.equal(table.columns[2].horizontal_align, "right");
  const access = await open("access", {});
  assert.equal((await inspect(access)).rows[0].col_0, "同事");
  const proposal = await run(access.id, {
    op: "preview",
    rev: access.rev,
    body: { kind: "member", target: other, role: "developer" },
  });
  assert.deepEqual(Object.values((await inspect(proposal)).rows[0]), ["角色", "普通成员", "开发"]);
});
test("web bridge selects the matching private route after sign-in and refuses a forwarded link", async (t) => {
  const { c, dir, open } = setup(t);
  const { id, rev } = await open("invite", { count: 1, maxUses: 2 });
  const path = join(dir, "direct.json");
  writeFileSync(path, JSON.stringify({ ...c, allowedConversations: [actor] }));
  let who = "ou_test";
  const run = service({ tenant: "corp", appId: "cli_test", chats: [], ai: c, controlFiles: [path] }, dir, {
    login: { poll: async () => ({ open_id: who, tenant_key: "corp" }) },
  });
  const session = (await run({ op: "poll", id })).session;
  const view = await run({ op: "view", id, session });
  assert.equal(view.data.control, true);
  const vote = { rating: "partial", tags: ["missing"], note: "" };
  await run({ op: "rate", id, session, edits: vote });
  assert.deepEqual((await run({ op: "view", id, session })).data.rating, vote);
  await assert.rejects(run({ op: "view", id, session, edits: { op: "confirm", rev } }));
  who = "ou_other";
  await assert.rejects(run({ op: "poll", id }), (e) => e.status === 403);
  assert.equal((await run({ op: "answer", id, session, edits: { op: "cancel", rev } })).status, 200);
  await assert.rejects(run({ op: "answer", id, session, edits: { op: "confirm", rev } }), (e) => e.status === 409);
});
test("show the effective prefix, keep untrusted notes literal, and show recent private batches", async (t) => {
  const { open, run } = setup(t);
  const draft = await open("invite", { count: 1, prefix: "camp01", note: "**成员**\n|A|B|\n|---|---|\n|甲|乙|" });
  assert.equal(draft.body.prefix, "CAMP01");
  await assert.rejects(open("invite", { count: 1, prefix: "--" }));
  const card = await renderA2ui(controlCard(draft));
  assert.equal(
    card.body.elements.some((v) => ["table", "markdown"].includes(v.tag)),
    false,
  );
  assert.ok(card.body.elements.some((v) => v.text?.content?.includes("**成员**")));
  await run(draft.id, { op: "confirm", rev: draft.rev });
  const list = await renderA2ui(controlCard(await open("invite", {})));
  assert.equal(list.body.elements.find((v) => v.tag === "table").rows.length, 1);
});

test("shutdown drains accepted actions without delaying the platform acknowledgement", async () => {
  const { trackActions } = await import("../../feedback/ai/controls.mjs");
  const pending = Promise.withResolvers();
  const handle = trackActions(() => {
    return { response: { accepted: true }, work: pending.promise };
  });
  assert.deepEqual(handle({}), { accepted: true });
  let closed = false;
  const draining = handle.drain().then(() => {
    closed = true;
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(closed, false);
  pending.resolve();
  await draining;
  assert.equal(closed, true);
});
test("a rehearsal never issues a batch, even when a client forges confirmation", async (t) => {
  const { open, run, count } = setup(t);
  const item = await open("invite", { rehearsal: true });
  assert.equal(item.rehearsal, true);
  const next = await run(item.id, { op: "preview", rev: item.rev, body: { count: 7, maxUses: 2 } });
  assert.equal(next.status, "sample");
  await assert.rejects(run(item.id, { op: "confirm", rev: next.rev }));
  assert.equal(count(), 0);
});
test("revoking a group permission invalidates the existing live table and export session", async (t) => {
  const { library } = await import("../../feedback/ai/workspace.mjs");
  const { c, p, save, dir } = setup(t),
    chat = "oc_example",
    group = { name: "物流", chat };
  p.routes.group = {
    platform: "feishu",
    realm: org,
    conversation: hash(chat),
    allow: ["pages", "history", "knowledge"],
  };
  save();
  c.library = { groups: [group] };
  const { url } = library(
    c,
    group,
    { name: "库存", columns: ["物品", "数量"], rows: [{ values: ["椅子", "三件"], quote: "椅子三件" }] },
    { text: "椅子三件", id: hash("source"), at: 30, sender: actor },
  );
  const id = url.split("/").pop();
  let member = true;
  const run = service({ tenant: "corp", appId: "cli_test", chats: [chat], ai: c }, dir, {
    login: { poll: async () => ({ open_id: "ou_test", tenant_key: "corp" }) },
    member: async () => member,
  });
  const { session } = await run({ op: "poll", id });
  assert.match(JSON.stringify((await run({ op: "view", id, session })).data), /椅子/);
  member = false;
  await assert.rejects(run({ op: "view", id, session }));
  member = true;
  p.routes.group.disabled = ["knowledge"];
  save();
  await assert.rejects(run({ op: "view", id, session }));
});
