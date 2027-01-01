// A case must use the preferred model before falling back, without double-running work or giving diagnosis a write tool.
import test from "node:test";
import assert from "node:assert/strict";
import { chooseNode, approvedTask } from "../bug-node.mjs";
import { probeSpec, runProbe } from "../bug-probe.mjs";
import { modelArgs } from "../bug-case.mjs";
import { planView } from "../bug-review-view.mjs";
import { realpathSync, mkdtempSync, writeFileSync, rmSync, mkdirSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("Book prefers mini, mini never bounces and only unstarted work can fall back", () => {
  const local = () => ({ host: "local" }),
    remote = () => ({ host: "mini" });
  assert.equal(chooseNode("book", remote, local).host, "mini");
  assert.equal(chooseNode("mini", assert.fail, local).host, "local");
  assert.equal(chooseNode("book", () => null, local).host, "local");
  assert.throws(
    () =>
      chooseNode(
        "book",
        () => {
          throw Error("lost_after_start");
        },
        local,
      ),
    /lost_after_start/,
  );
});
test("a remote input cannot switch from diagnosis to repair without the matching claimed plan", () => {
  const task = { repo: "org/project", number: 550, base: "a".repeat(40), revision: "r" };
  const p = {
    ...task,
    analysis: { base: task.base },
    eligible: 1,
    decision: "approve",
    claimed: 123,
    owner: "a",
    reviewer: "a",
  };
  assert.equal(approvedTask({ ...task, review: p.analysis }, null), null);
  const request = { ...task, planId: "b".repeat(64) };
  for (const change of [
    { claimed: null },
    { invalid: "superseded" },
    { reviewer: "b" },
    { repo: "org/other" },
    { number: 55 },
    { revision: "s" },
    { result: "draft" },
    { analysis: { base: "bad" } },
  ])
    assert.throws(() => approvedTask(request, { ...p, ...change }), /approval/);
  assert.deepEqual(approvedTask(request, p), p.analysis);
});
test("only diagnosis gets the isolated reproduction tool and it remains read-only", () => {
  for (const repair of [true, false]) {
    const args = modelArgs({ model: "test" }, repair, "/checkout/.git/schema", "/scratch/probe");
    assert.equal(args[args.indexOf("--sandbox") + 1], repair ? "workspace-write" : "read-only");
    assert.equal(args.join(" ").includes("mcp_servers.repro.command"), !repair);
    assert.ok(args.includes('model_reasoning_effort="high"'));
    assert.ok(args.includes("sandbox_workspace_write.network_access=false"));
  }
});
test("probe only accepts tracked test paths, never a nested command or a symlink escape", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "case-")));
  try {
    mkdirSync(join(root, "tests"));
    const spec = "tests/one.test.ts";
    writeFileSync(join(root, spec), "");
    symlinkSync("/etc/passwd", join(root, "tests", "escape.test.ts"));
    const allowed = new Set([spec, "tests/escape.test.ts"]);
    assert.ok(probeSpec(root, spec, allowed));
    for (const path of ["tests/escape.test.ts", "tests/no.test.ts", "../other.test.ts", "--config", spec + ";evil"])
      assert.throws(() => probeSpec(root, path, allowed));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
test("production proposal exposes the node and separates environment checks from incident reproduction", () => {
  const view = planView({
    repo: "org/project",
    number: 1,
    title: "foo",
    branch: "main",
    analysis: {
      base: "1234567890",
      symptom: "x",
      steps: "s",
      scope: "s",
      risk: "r",
      estimate: "e",
      reproduction: "not_run",
      runtime: { host: "mini", unit: 1, browser: 2, video: 1 },
    },
  });
  const text = JSON.stringify(view);
  assert.match(text, /Mac mini/);
  assert.match(text, /未实测/);
  assert.match(text, /浏览器 2/);
});

test("probe denies unauthorized jobs before inspecting any paths", () => {
  assert.throws(
    () =>
      runProbe(
        {
          get dir() {
            throw Error("read_before_check");
          },
        },
        { kind: "unit" },
      ),
    (e) => !e.message.includes("read_before_check"),
  );
});

import { fixturePlans, proposal } from "./review-fixture.mjs";
test("a recheck can only send a pending plan back for diagnosis, never erase an owner decision", () => {
  const c = { repo: "org/app", bugGovernance: { base: "main" } },
    plans = fixturePlans(c);
  const p = plans.propose(c.repo, 1, "title", "rev", proposal);
  assert.throws(() => plans.recheck(p.id, 2));
  const retry = plans.recheck(p.id, 1);
  assert.equal(retry.decision, "revise");
  assert.equal(retry.reviewer, null);
  assert.throws(() => plans.claim(p.id, c.repo, 1, "rev", proposal.base));
  assert.throws(() => plans.recheck(p.id, 1));
  const newer = plans.propose(c.repo, 1, "title", "rev", proposal);
  plans.answer(newer.id, "owner", "approve");
  assert.throws(() => plans.recheck(newer.id, 1));
});
