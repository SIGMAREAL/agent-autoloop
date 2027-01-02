// Rating a report must never approve a fix, reveal another person's answer, or duplicate a learning signal.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { viewPlan, savePlan } from "../../feedback/ai/view-link.mjs";
import { service } from "../service.mjs";
import { ratingSignals, currentRatings } from "../../feedback/ai/page-rating.mjs";
test("signed-in viewers rate the same answer independently and may revise a single vote", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ratings-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const id = savePlan(dir, viewPlan({ days: 7 }, "oc_team", false));
  let member = true;
  const run = service({ tenant: "t", chats: ["oc_team"] }, dir, {
    login: { poll: async (pending) => ({ open_id: pending, tenant_key: "t" }) },
    member: async () => member,
    query: async () => ({ value: 1 }),
  });
  const login = async (pending) => (await run({ op: "poll", id, pending })).session;
  const session = await login("ou_alice"),
    second = await login("ou_bob");
  const edits = { rating: "miss", tags: ["unclear", "root"], note: "请追查第一次异常" };
  const vote = { id, op: "rate", session, edits };
  await assert.rejects(run({ ...vote, session: "missing" }), { status: 401 });
  for (const extra of [
    { choice: "approve" },
    { actor: "ou_bob" },
    { rating: "invalid" },
    { tags: ["forged"] },
    { tags: ["root", "root"] },
    { note: "private@example.com" },
  ])
    await assert.rejects(run({ ...vote, edits: { ...edits, ...extra } }), { status: 400 });
  assert.deepEqual((await run(vote)).data, edits);
  const view = async (session) => (await run({ op: "view", session, id })).data.rating;
  assert.deepEqual(await view(session), edits);
  assert.equal(await view(second), undefined);
  const end = Date.now() + 60000;
  const read = () => ratingSignals(dir, end);
  const first = read()[0];
  assert.equal(first.scenario, "statistics");
  assert.equal(first.trace.note, edits.note);
  assert.ok(!JSON.stringify(first).includes("ou_alice") && !JSON.stringify(first).includes(id));
  await run(vote);
  assert.equal(read()[0].ref, first.ref);
  await run({ ...vote, edits: { rating: "good", tags: ["clear"], note: "" } });
  assert.equal(read().length, 1);
  assert.notEqual(read()[0].ref, first.ref);
  assert.equal(currentRatings(dir, [first.ref]), false);
  await run({ ...vote, session: second });
  assert.equal(read().length, 2);
  assert.ok(
    currentRatings(
      dir,
      read().map((v) => v.ref),
    ),
  );
  member = false;
  await assert.rejects(run(vote), { status: 403 });
});
