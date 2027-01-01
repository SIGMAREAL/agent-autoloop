// No cached identities or client edits should turn a saved aggregate view into a privileged one.
import test from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { viewPlan, savePlan } from "../../feedback/ai/view-link.mjs";
import { service } from "../service.mjs";
test("each authenticated load queries again, checks membership, and constrains saved plans", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "views-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const id = savePlan(dir, viewPlan({ days: 7 }, "oc_team", false));
  let member = true,
    queries = 0;
  const run = service({ tenant: "t", chats: ["oc_team"], detail: "oc_admin" }, dir, {
    member: async () => member,
    login: { poll: async () => ({ open_id: "ou_user", tenant_key: "t" }) },
    query: async (c, p) => ({ p, seq: ++queries }),
  });
  await assert.rejects(run({ id, op: "view" }), { status: 401 });
  const { session } = await run({ id, op: "poll" });
  const get = { op: "view", id, session };
  assert.equal((await run(get)).data.seq, 1);
  assert.equal((await run(get)).data.seq, 2);
  for (const edits of [
    { detail: true },
    { scope: "oc_admin" },
    { blocks: ["Records"] },
    { sql: "SELECT 1" },
    { invitationCodes: ["A"] },
  ]) {
    await assert.rejects(run({ ...get, op: "save", edits }), { status: 400 });
  }
  const saved = await run({ ...get, op: "save", edits: { metric: "withDrag", days: 14 } });
  assert.equal((await run({ ...get, id: saved.data.id })).data.p.period.days, 14);
  member = false;
  await assert.rejects(run(get), { status: 403 });
  await run({ ...get, op: "logout" });
  await assert.rejects(run(get), { status: 401 });
});

test("a launch through the release symlink reads the connector config instead of exiting successfully", (t) => {
  if (process.platform !== "darwin") return t.skip("macOS launchd");
  const dir = mkdtempSync(join(tmpdir(), "boot-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  symlinkSync(join(import.meta.dirname, ".."), join(dir, "active"));
  const child = spawnSync(
    process.execPath,
    [join(dir, "active", "service.mjs"), join(dir, "missing-connector-config.json")],
    { encoding: "utf8", timeout: 10000 },
  );
  assert.equal(child.status, 1);
  assert.match(child.stderr, /ENOENT.*missing-connector-config/);
});
