// A second question must reuse durable evidence without leaking it or silently replacing a disputed fact.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { library, libraryPage, selectPeople, composeAnswer, preferences } from "../workspace.mjs";
import { loadPlan } from "../../../../packages/a2ui/pages.mjs";
import { loadView } from "@agent-autoloop/a2ui";
import { hash } from "../../../../platforms/core/rbac.mjs";
const chat = "oc_A",
  user = hash("user"),
  realm = hash("app");
function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), "workspace-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { viewStore: dir, stateDir: dir, access: { realm }, library: { groups: [{ chat, name: "采购组" }] } };
}
const group = { chat, name: "采购组" },
  source = {
    id: hash("msg"),
    sender: user,
    at: 1700000000000,
    text: "耳机一号 借给 小王\n相机一号 借给 小张\n东区 联系 小文",
  };
const collection = { name: "设备借用", columns: ["设备", "借用人"] };
const one = { values: ["耳机一号", "小王"], quote: "耳机一号 借给 小王" };
const save = (c, rows = [one], proof = source) => library(c, group, { ...collection, rows }, proof);
test("one bookmark follows revisions and a second subject uses its own schema", (t) => {
  const c = setup(t),
    a = save(c);
  assert.equal(a.added, 1);
  assert.equal(save(c).added, 0);
  const b = save(c, [{ values: ["相机一号", "小张"], quote: "相机一号 借给 小张" }]);
  assert.equal(a.url, b.url);
  const other = library(
    c,
    group,
    { name: "联系人", columns: ["片区", "姓名"], rows: [{ values: ["东区", "小文"], quote: "东区 联系 小文" }] },
    source,
  );
  assert.notEqual(other.url, b.url);
  const page = libraryPage(c, loadPlan(c.viewStore, a.url.split("/").pop()));
  assert.match(JSON.stringify(page), /相机一号/);
  assert.doesNotMatch(JSON.stringify(page), /小文/);
  assert.equal(library(c, group, { name: "设备借用", query: "小张" }).rows.length, 1);
  assert.equal(library(c, { ...group, chat: "oc_B" }, {}).tables.length, 0);
  assert.throws(() =>
    libraryPage({ ...c, access: { realm: hash("else") } }, loadPlan(c.viewStore, a.url.split("/").pop())),
  );
});
test("unsupported claims roll back the batch and conflicts require a fresh confirmation tied to this revision", (t) => {
  const c = setup(t);
  assert.throws(() => save(c, [one, { ...one, values: ["耳机一号", "小张"] }]), /evidence/);
  assert.equal(library(c, group, {}).tables.length, 0);
  save(c);
  const text = "耳机一号 借给 小张",
    proof = { ...source, id: hash("two"), text };
  const r = save(c, [{ values: ["耳机一号", "小张"], quote: text }], proof);
  assert.equal(r.conflicts.length, 1);
  assert.equal(r.rows[0].values[1], "小王");
  const confirm = r.conflicts[0].confirm;
  assert.throws(() => library(c, group, { name: collection.name, confirm }, proof));
  const changed = library(c, group, { name: collection.name, confirm }, { ...proof, text: confirm, id: hash("three") });
  assert.equal(changed.rows[0].values[1], "小张");
  assert.equal(library(c, group, { name: collection.name, history: "耳机一号" }).revisions.length, 2);
  assert.throws(() => library(c, group, { name: collection.name, confirm }, { ...proof, text: confirm }));
});
test("people filters use the role at the time, preserve unknowns and distinguish the team from others", () => {
  const rows = [user, "B", "C", null].map((sender) => ({ sender, at: 50 }));
  const roles = [user, "B", "C"].map((id) => ({ id, role: "采购", from: id === "C" ? 60 : 1 }));
  assert.deepEqual(selectPeople(rows, user, { role: "采购", people: "others" }, roles), {
    items: [rows[1]],
    unknown: 2,
  });
  assert.deepEqual(selectPeople(rows, user, { role: "采购", people: "team" }, roles).items, rows.slice(0, 2));
});
test("private preferences are bounded settings and cannot become another user's instructions", (t) => {
  const c = setup(t);
  preferences(c, user, { length: "brief" });
  assert.deepEqual(preferences(c, user), { length: "brief" });
  assert.deepEqual(preferences(c, hash("other")), {});
  assert.throws(() => preferences(c, user, { rights: "all" }));
});
test("composed answers keep rich details behind a scoped button", (t) => {
  const c = setup(t),
    result = composeAnswer(c, chat, {
      title: "盘点",
      answer: "借出两台",
      blocks: [
        { type: "text", text: "## 交接" },
        { type: "table", headers: ["器材", "数量"], rows: [["相机", "2"]] },
      ],
    });
  const card = loadView(c.stateDir, result.uiCards[0].text),
    plan = loadPlan(c.viewStore, result.url.split("/").pop());
  assert.equal(plan.scope, chat);
  assert.match(JSON.stringify(plan.surface), /交接/);
  assert.match(JSON.stringify(card), /借出两台/);
  assert.doesNotMatch(JSON.stringify(card), /相机/);
});
