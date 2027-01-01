// A forwarded link cannot disclose titles and a cached login must not bypass current group membership.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { service } from "../service.mjs";
import { savePlan } from "../../../packages/a2ui/pages.mjs";
test("development feed is live, group scoped and read only", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pr-feed-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const id = savePlan(dir, { source: "document", scope: "oc_team", feed: "pulls" });
  let allowed = true;
  const run = service(
    {
      tenant: "t",
      chats: [],
      pageChats: ["oc_team"],
      notificationChat: "oc_team",
      notificationRepos: () => ["org/api"],
    },
    dir,
    { member: async () => allowed, login: { poll: async () => ({ open_id: "ou_user", tenant_key: "t" }) } },
  );
  const { session } = await run({ id, op: "poll" });
  const view = { id, op: "view", session };
  const row = {
    repo: "org/api",
    number: 3,
    title: "真实标题",
    state: "open",
    author: "Sam",
    createdAt: "2027-01-01T00:00:00Z",
  };
  const save = () =>
    writeFileSync(
      join(dir, "pulls-" + id + ".json"),
      JSON.stringify({
        history: [{ ...row, number: 4, title: "历史记录", state: "closed", mergedAt: row.createdAt }],
        groups: [
          { ref: "om_update", rows: [row] },
          { ref: "om_m", rows: [row, { ...row, repo: "private/other", title: "secret" }] },
        ],
      }),
    );
  save();
  const r = await run(view);
  assert.equal(r.data.live, true);
  assert.equal(JSON.stringify(r).match(/真实标题/g)?.length, 1);
  assert.match(JSON.stringify(r), /历史记录/);
  assert.doesNotMatch(JSON.stringify(r), /secret/);
  row.state = "closed";
  save();
  assert.match(JSON.stringify(await run(view)), /已关闭/);
  await assert.rejects(run({ ...view, op: "save" }), { status: 400 });
  allowed = false;
  await assert.rejects(run(view), { status: 403 });
});
