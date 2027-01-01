// Web links must stay inside the original conversation and cannot become editable queries or replay confirmations.
import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtempSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { hash } from "../access.mjs";
import { savePlan } from "../../../packages/a2ui/pages.mjs";
import { service } from "../service.mjs";
import { digest } from "../../feedback/ai/governance.mjs";
import { BugConfirmations, confirmationCard } from "../../feedback/ai/bug-confirm.mjs";
import { messageView, issueCreatedView, renderA2ui, resourceView, reportView } from "../../../platforms/feishu/ui.mjs";
import { templateFor } from "../../../packages/a2ui/design.mjs";
import { resolveDocument } from "../../../web/packages/a2ui/document.mjs";
const idOf = (card) =>
  card.body.elements
    .flatMap((e) => e.behaviors || [])
    .find((a) => a.type === "open_url" && a.default_url?.includes("/v/"))
    ?.default_url.split("/")
    .pop();
function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), "pages-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const scope = "oc_project",
    actor = "ou_sender";
  let current = actor,
    member = true;
  const cfg = {
    stateDir: dir,
    allowedConversations: [hash(scope)],
    bugGovernance: { target: scope, live: false, confirmation: { preview: true, transport: "form" } },
  };
  const run = service({ tenant: "test", chats: ["oc_main"], pageChats: [scope], bugs: cfg }, dir, {
    member: async (c) => member && c === scope,
    login: { poll: async () => ({ open_id: current, tenant_key: "test" }) },
    query: () => assert.fail("unexpected report query"),
  });
  const login = async (id, who = actor) => {
    current = who;
    return (await run({ op: "poll", id })).session;
  };
  return { dir, run, login, scope, actor, cfg, remove: () => (member = false) };
}

test("message uses a stable DM link without exposing Id or giving others access", async (t) => {
  const { dir, run, login, actor } = setup(t);
  const view = messageView("回复", "甲 | 乙\n---|---\n1 | 2");
  const render = () => renderA2ui(view, { page: { dir, user: actor } });
  const id = idOf(await render());
  assert.match(id, /^[a-f0-9]{64}$/);
  assert.equal(idOf(await render()), id);
  await assert.rejects(run({ id, op: "view" }), { status: 401 });
  await assert.rejects(login(id, "ou_else"), { status: 403 });
  const session = await login(id);
  const { data } = await run({ op: "view", id, session });
  assert.equal(templateFor(data.surface.createSurface.surfaceId).name, "Message");
  const nodes = await resolveDocument(data);
  assert.equal(nodes.children[0].text, view.messages[0].createSurface.dataModel.answer);
  await assert.rejects(run({ op: "save", id, session, edits: { scope: "oc_main" } }), { status: 400 });
  await assert.rejects(run({ op: "answer", id, session, edits: { choice: "confirm" } }), { status: 400 });
});
test("entity pages keep GitHub links and recheck group access on each visit", async (t) => {
  const { dir, scope, run, login, remove } = setup(t);
  const view = issueCreatedView("owner/repo", {
    title: "修复",
    number: 7,
    user: { login: "tester" },
    created_at: "2026-12-10T00:00:00Z",
  });
  const id = savePlan(dir, { source: "document", scope, title: view.title, surface: view.messages[0] });
  const session = await login(id);
  const args = { id, op: "view", session };
  const { data } = await run(args);
  assert.match(JSON.stringify(await resolveDocument(data)), /github.com\/owner\/repo\/issues\/7/);
  remove();
  await assert.rejects(run(args), { status: 403 });
});
test("existing report and expiring asset links get no shadow pages", async (t) => {
  const { dir, scope } = setup(t);
  const url = "https://maozai-ops.zhuyuxiang2xpi.workers.dev/v/" + "b".repeat(64);
  for (const view of [
    reportView("图表", "说明", url),
    resourceView("assets", "图片", [], {
      label: "素材",
      url: "https://maozai-assets-api.zhuyuxiang2xpi.workers.dev/s/" + "x".repeat(43),
    }),
  ]) {
    const c = await renderA2ui(view, { page: { dir, chat: scope } });
    assert.equal(c.body.elements.filter((e) => e.tag === "button").length, 1);
  }
});
test("web and Feishu share the same reporter, expiry and single decision", async (t) => {
  const { dir, scope, actor, run, login, cfg } = setup(t);
  const db = new DatabaseSync(join(dir, "feedback.sqlite"));
  const records = new BugConfirmations({ db }, cfg);
  const draft = { title: "现象", module: "界面", summary: "未显示", device: { state: "unknown" } };
  const insert = (id, age = 0) =>
    db
      .prepare("INSERT INTO bug_drafts(id,draft,reporter,ref,created) VALUES(?,?,?,?,?)")
      .run(id, JSON.stringify(draft), digest([cfg.allowedConversations[0], actor]), "om_" + id, Date.now() - age);
  const link = async (key) => idOf(await confirmationCard(draft, null, dir, { dir, chat: scope, draft: key }));
  const key = "d".repeat(64);
  insert(key);
  const id = await link(key);
  const read = { id, op: "view", session: await login(id, "ou_else") };
  const answer = { ...read, op: "answer", edits: { choice: "confirm", note: "已重现" } };
  await assert.rejects(run(answer), { status: 403 });
  const session = await login(id);
  const data = (await run({ ...read, session })).data;
  assert.match(JSON.stringify(await resolveDocument(data)), /ops_bug_confirm/);
  await assert.rejects(run({ ...answer, session, edits: { choice: "confirm", actor } }), { status: 400 });
  await assert.rejects(run({ ...answer, session, edits: { choice: "confirm", note: "https://unknown" } }), {
    status: 400,
  });
  const result = await run({ ...answer, session });
  assert.match(result.data.title, /已确认/);
  assert.equal(records.answer("om_" + key, actor, "cancel"), false);
  await assert.rejects(run({ ...answer, session }), { status: 409 });
  const expired = "e".repeat(64);
  insert(expired, 86400001);
  await assert.rejects(run({ ...answer, session, id: await link(expired) }), { status: 409 });
  cfg.bugGovernance = { target: scope, mode: "delivery", live: true };
  assert.equal((await run({ ...read, session })).data.canAnswer, false);
  await assert.rejects(run({ ...answer, session }), { status: 409 });
  db.close();
});

test("plain answers and single entities do not create shadow documents", async (t) => {
  const { dir, actor } = setup(t);
  for (const v of [
    messageView("问答", "今天没有新增"),
    issueCreatedView("owner/repo", {
      title: "修复",
      number: 7,
      user: { login: "tester" },
      created_at: "2026-12-10T00:00:00Z",
    }),
  ]) {
    assert.equal(idOf(await renderA2ui(v, { page: { dir, user: actor } })), undefined);
  }
});
