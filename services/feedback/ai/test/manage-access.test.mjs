// Owner changes must not escape the selected group or member, or survive a stale/forged confirmation.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { hash, policy, decide } from "../../../../platforms/core/rbac.mjs";
import { manage } from "../manage-access.mjs";
import { serviceActors } from "../service-actors.mjs";
const realm = hash("enterprise"),
  boss = hash("boss"),
  alice = hash("a"),
  bob = hash("b"),
  chat = hash("group"),
  platform = "feishu";
const owner = { platform, realm, actor: boss, conversation: boss, route: "owner" };
const dm = (actor) => ({ ...owner, route: "members", actor, conversation: actor });
const group = { ...dm(alice), route: "ops", conversation: chat };
function fixture(t) {
  const dir = mkdtempSync(tmpdir() + "/permissions-"),
    file = dir + "/policy",
    db = new DatabaseSync(":memory:");
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const both = { platform, realm, allow: ["self", "statistics", "assets"], shared: ["statistics", "assets"] };
  const p = {
    owner: [realm + ":" + boss],
    operator: owner,
    roles: { [realm + ":" + alice]: "operations" },
    routes: {
      owner: { platform, realm, direct: true, only: boss, allow: ["configuration", "roles", "business", "invite"] },
      members: {
        ...both,
        direct: true,
        exclude: boss,
        allow: [...both.allow, "invite", "detail", "raw", "business", "roles"],
        grants: { [alice]: ["detail"] },
      },
      ops: { ...both, conversation: chat },
      other: { ...both, realm: hash("other"), conversation: chat },
    },
  };
  writeFileSync(file, JSON.stringify(p), { mode: 0o600 });
  const directory = {
    groups: [{ id: chat, name: "产品运营" }],
    members: [
      { id: alice, name: "阿豹" },
      { id: bob, name: "阿豹" },
    ],
  };
  let count = 0;
  const writes = [];
  const call = (
    args = {},
    text = "请管理权限",
    actor = owner,
    sync = (a, b) => writes.push(serviceActors(b, ["invitations.create", "products.list"])),
  ) =>
    manage(
      {
        file,
        db,
        events: [{ actor, message: { text }, id: hash(String(++count)) }],
        directory: async () => directory,
        sync,
      },
      args,
    );
  return { call, writes, file, directory };
}
test("only private owner can list and preview, duplicate users require selection", async (t) => {
  const { call } = fixture(t);
  await assert.rejects(call({}, "查询", dm(alice)));
  await assert.rejects(call({}, "查询", { ...group, actor: boss }));
  assert.equal((await call()).groups.length, 1);
  await assert.rejects(call({ kind: "member", target: "阿豹", role: "operations" }), /ambiguous/);
  await assert.rejects(call({ kind: "member", target: alice, role: "superadmin" }));
  await assert.rejects(call({ kind: "group", target: chat, permission: "raw", mode: "deny" }));
});
test("group denial overrides roles, confirmation is exact, single use and scoped", async (t) => {
  const { call, file } = fixture(t);
  const args = { kind: "group", target: chat, permission: "statistics", mode: "deny" };
  const { confirm } = await call(args);
  assert.ok(confirm);
  assert.equal(decide(policy(file), group, "statistics").role, "operations");
  await assert.rejects(call({ confirm }, "引文 " + confirm));
  await assert.rejects(call({ confirm }, confirm, dm(alice)));
  await call({ confirm }, confirm);
  assert.throws(() => decide(policy(file), group, "statistics"));
  assert.equal(decide(policy(file), dm(alice), "statistics").role, "operations");
  await assert.rejects(call({ confirm }, confirm));
  const undo = await call({ ...args, mode: "allow" });
  await call({ confirm: undo.confirm }, undo.confirm);
  assert.equal(decide(policy(file), group, "statistics").role, "operations");
});
test("per-member denial overrides role and syncs service without affecting others", async (t) => {
  const { call, file, writes } = fixture(t);
  const update = { kind: "member", target: alice, permission: "invite", mode: "deny" };
  const { confirm } = await call(update);
  const stale = await call({ ...update, target: bob, mode: "allow" });
  await call({ confirm }, confirm);
  assert.throws(() => decide(policy(file), dm(alice), "invite"));
  assert.equal(decide(policy(file), dm(alice), "detail").role, "operations");
  assert.equal(writes.at(-1).length, 1);
  await assert.rejects(call({ confirm: stale.confirm }, stale.confirm), /stale/);
  const second = await call({ kind: "member", target: bob, role: "operations" });
  await call({ confirm: second.confirm }, second.confirm);
  assert.deepEqual(writes.at(-1)[1].actions, ["invitations.create"]);
  assert.equal(decide(policy(file), dm(bob), "invite").role, "operations");
});
test("failed publishing cannot grant optimistic business access", async (t) => {
  const { call, file } = fixture(t);
  const { confirm } = await call({ kind: "member", target: bob, role: "admin" });
  await assert.rejects(
    call({ confirm }, confirm, owner, () => {
      throw Error("offline");
    }),
  );
  assert.throws(() => decide(policy(file), dm(bob), "business"));
});

test("permissions cannot drift across a rename", async (t) => {
  const { file, directory, call } = fixture(t);
  const { confirm } = await call({ kind: "member", target: bob, permission: "raw", mode: "allow" });
  directory.members[1].name = "另一位";
  await assert.rejects(call({ confirm }, confirm), /stale_identity/);
  assert.throws(() => decide(policy(file), dm(bob), "raw"));
});
test("a member can lose a shared permission and restore the inherited value without changing the group", async (t) => {
  const { call, file } = fixture(t);
  for (const mode of ["deny", "inherit"]) {
    const { confirm } = await call({ kind: "member", target: alice, permission: "assets", mode });
    await call({ confirm }, confirm);
    if (mode === "deny") assert.throws(() => decide(policy(file), dm(alice), "assets"));
    else assert.equal(decide(policy(file), dm(alice), "assets").role, "operations");
    assert.equal(decide(policy(file), group, "assets").role, "operations");
  }
});
test("administrator preview discloses role-only business privileges without making them grantable switches", async (t) => {
  const { call } = fixture(t);
  const { before, after } = await call({ kind: "member", target: bob, role: "admin" });
  assert.deepEqual(before.roleOnly, []);
  assert.deepEqual(after.roleOnly, ["后台业务读写", "管理下级角色"]);
  await assert.rejects(call({ kind: "member", target: bob, permission: "business", mode: "allow" }));
});
