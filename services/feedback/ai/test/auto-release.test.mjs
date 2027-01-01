// A stale approval, failed review or lost merge response must not ship different code or claim a healthy release.
import test from "node:test";
import assert from "node:assert/strict";
import { releaseStep, allowedChange } from "../auto-release.mjs";
const revision = "a".repeat(40),
  tree = "b".repeat(40),
  head = "c".repeat(40),
  merge = "d".repeat(40);
function fixture() {
  const job = {
    revision,
    tree,
    head,
    pr: 12,
    status: "review",
    changes: [{ path: "services/feedback/ai/reply-guide.md", type: "blob", mode: "100644" }],
  };
  const calls = [];
  let main = revision;
  const ports = {
    async inspect() {
      return { main, head, tree, parent: revision, merged: main === merge ? merge : null };
    },
    async gate() {
      calls.push("gate");
      return { result: "passed", head, revision, tree, tests: true, review: true };
    },
    async merge() {
      calls.push("merge");
      main = merge;
    },
    async verify() {
      return true;
    },
    async ship() {
      calls.push("ship");
      return { result: "live", revision: merge, healthy: true };
    },
  };
  const step = async () => Object.assign(job, await releaseStep(job, ports));
  return { job, ports, calls, step };
}
test("a clean reviewed tree advances through the merged SHA and live checks", async () => {
  const { job, calls, step } = fixture();
  for (let i = 0; i < 6 && job.status !== "live"; i++) await step();
  assert.deepEqual(calls, ["gate", "merge", "ship"]);
  assert.equal(job.status, "live");
  assert.equal(job.merge, merge);
});
test("a response lost after GitHub merged is reconciled, never sent again", async () => {
  const { job, calls, ports, step } = fixture();
  const apply = ports.merge;
  ports.merge = async () => {
    await apply();
    throw Error("disconnected");
  };
  for (let i = 0; i < 6 && job.status !== "live"; i++) await step();
  assert.equal(job.status, "live");
  assert.equal(calls.filter((x) => x === "merge").length, 1);
});
test("failed checks, findings or a receipt for another revision stop delivery", async () => {
  for (const bad of [{ tests: false }, { review: false }, { head: merge }, { result: "failed" }]) {
    const { ports, step, calls } = fixture(),
      gate = ports.gate;
    ports.gate = async () => ({ ...(await gate()), ...bad });
    assert.equal((await step()).status, "rejected");
    assert.deepEqual(calls, ["gate"]);
  }
});
test("a change of commit, base or privileges between review and merge invalidates approval", async () => {
  for (const delta of [{ main: head }, { head: merge }, { parent: tree }, { tree: merge }]) {
    const { ports, step, calls } = fixture();
    await step();
    const inspect = ports.inspect;
    ports.inspect = async () => ({ ...(await inspect()), ...delta });
    assert.equal((await step()).status, "changed");
    assert.deepEqual(calls, ["gate"]);
  }
});
test("only a matching production receipt completes the order and a verified rollback is visible", async () => {
  for (const [receipt, state] of [
    [{ result: "live", healthy: true, revision: head }, "incident"],
    [{ result: "rolled_back", healthy: true, revision }, "rolled_back"],
    [{ result: "rolled_back", healthy: false, revision }, "incident"],
  ]) {
    const { job, ports, step } = fixture();
    ports.ship = async () => receipt;
    for (let i = 0; i < 5 && !["incident", "rolled_back", "live"].includes(job.status); i++) await step();
    assert.equal(job.status, state);
  }
});
test("the chat may not update its own review, approval, launch configuration or dependencies", () => {
  for (const path of [
    "scripts/assistant-delivery.mjs",
    "services/feedback/ai/work-orders.mjs",
    "services/feedback/ai/main.mjs",
    "services/feedback/ai/../secret.mjs",
    "services/feedback/ai/package.json",
    "web/packages/templates/document.jsx",
    "web/packages/templates/assets/cards.jsx",
    ...["business", "context-work", "members", "production-data", "provision-business", "governance", "tools"].map(
      (name) => "services/feedback/ai/" + name + ".mjs",
    ),
  ])
    assert.equal(allowedChange(path), false);
  assert.equal(allowedChange("services/feedback/ai/workspace.mjs"), true);
  assert.equal(allowedChange("web/packages/templates/reports/report.jsx"), true);
});
