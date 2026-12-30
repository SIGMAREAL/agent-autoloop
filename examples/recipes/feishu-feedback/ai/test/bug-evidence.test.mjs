// Keep unrelated activity, historical fixes and static edges out of incident-level proof.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { urgency } from "../governance.mjs";
import { signals } from "../bug-signals.mjs";
import { historyEvidence, inspectSource, traceSymbol } from "../bug-investigation.mjs";

test("unrecovered repeated loss of access warrants containment even for one report", () => {
  assert.equal(urgency({ impact: 8, risk: "locked_out" }).priority, "立即止损");
  assert.equal(urgency({ impact: 8, risk: "recovered" }).priority, "当日排查");
  assert.equal(urgency({ impact: 3, risk: "value_at_risk" }).priority, "插队评估");
  assert.equal(urgency({ impact: 3, risk: "value_at_risk", emergency: true }).priority, "立即止损");
  assert.equal(urgency({ impact: 1, risk: "locked_out" }).priority, "待排期");
});
const at = Date.now();
test("only an isolated matching restart burst can be a lead, not a verified crash", async () => {
  const row = { starts: 5, ends: 1, version: "2.1.3", platform: "macos", device_id: "SECRET", minutes: 18 };
  const probe = (rows, appVersion = "2.1.3") =>
    signals({ scope: "startup", at, appVersion, platform: "macos" }, { reader: {} }, async () => ({
      rows,
      complete: true,
    }));
  const x = await probe([row]);
  assert.equal(x.state, "candidate");
  assert.doesNotMatch(JSON.stringify(x), /SECRET/);
  assert.notEqual((await probe([row, row])).state, "candidate");
  assert.notEqual((await probe([row], undefined || "")).state, "candidate");
  assert.notEqual((await probe([{ ...row, ends: 5 }])).state, "candidate");
});
test("operation context and truncated results do not identify a user", async () => {
  const x = await signals({ scope: "feeding", at }, { reader: {} }, async () => ({
    rows: [{ minutes: 5, version: "1.2.3", device_id: "raw-123" }],
    complete: false,
  }));
  assert.notEqual(x.state, "candidate");
  assert.doesNotMatch(JSON.stringify(x), /raw-123/);
  let called = false;
  await signals({ scope: "travel", at, petName: "a' OR true" }, { reader: {} }, async () => {
    called = true;
  });
  assert.equal(called, false);
});
test("an unnumbered historical patch must be reachable, and a symbol trace needs both a call and a definition", async (t) => {
  const source = mkdtempSync(join(tmpdir(), "diagnosis-"));
  t.after(() => rmSync(source, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", ["-C", source, ...args], { encoding: "utf8" }).trim();
  git("init", "-q");
  mkdirSync(join(source, "src"));
  const commit = (msg) => {
    git("add", "src");
    git("-c", "user.name=test", "-c", "user.email=test@example.org", "commit", "-qm", msg);
    return git("rev-parse", "HEAD");
  };
  writeFileSync(join(source, "src/a.ts"), "export function writeEntry(){ return false }\n");
  writeFileSync(join(source, "src/b.ts"), "const x = writeEntry();\n// emptyRoute()\n");
  commit("base");
  writeFileSync(join(source, "src/a.ts"), "export function writeEntry(){ return true }\n");
  const hash = commit("restore writes");
  git("update-ref", "refs/remotes/origin/main", hash);
  const cfg = { source, base: "main" };
  const list = historyEvidence(cfg, {
    number: 10,
    state: "closed",
    body: "fixed " + hash.slice(0, 10) + " deadbeef1234",
  });
  assert.equal(list.length, 1);
  assert.match(list[0].patch, /return true/);
  const replaced = git(
    "-c",
    "user.name=test",
    "-c",
    "user.email=test@example.org",
    "commit-tree",
    "HEAD^{tree}",
    "-p",
    "HEAD^",
    "-m",
    "restore writes",
    "-m",
    "before rebase",
  );
  const equivalent = historyEvidence(cfg, { number: 10, body: replaced });
  assert.equal(equivalent[0]?.commit, hash.slice(0, 12));
  const unrelated = git(
    "-c",
    "user.name=test",
    "-c",
    "user.email=test@example.org",
    "commit-tree",
    "HEAD~1^{tree}",
    "-p",
    "HEAD",
    "-m",
    "restore writes",
  );
  assert.deepEqual(historyEvidence(cfg, { number: 10, body: unrelated }), []);
  assert.throws(() => inspectSource(cfg, { file: "src/a.ts", line: 2 }), /invalid_source_line/);
  assert.equal(traceSymbol(cfg, "writeEntry").calls[0].file, "src/b.ts");
  assert.equal(traceSymbol(cfg, "writeEntry").definitions[0].file, "src/a.ts");
  assert.equal(traceSymbol(cfg, "emptyRoute").calls.length, 0);
  assert.throws(() => traceSymbol(cfg, "--help"));
});
test("incident references in verification records can recover a repair without a ticket trailer", (t) => {
  const source = mkdtempSync(join(tmpdir(), "record-"));
  t.after(() => rmSync(source, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", ["-C", source, ...args], { encoding: "utf8" }).trim();
  git("init", "-q");
  mkdirSync(join(source, "src"));
  const doc = "openspec/changes/fix-state/verification.md";
  mkdirSync(join(source, "openspec/changes/fix-state"), { recursive: true });
  const commit = (msg) => {
    git("add", ".");
    git("-c", "user.name=test", "-c", "user.email=test@example.org", "commit", "-qm", msg);
    return git("rev-parse", "HEAD");
  };
  writeFileSync(join(source, "src/a.ts"), "const ok=false");
  commit("base");
  writeFileSync(join(source, "src/a.ts"), "const ok=true");
  writeFileSync(join(source, doc), "Issue: https://github.com/example/app/issues/912\nReproduced with old handler.");
  const hash = commit("restore state");
  git("update-ref", "refs/remotes/origin/main", hash);
  const cfg = { source, base: "main" };
  assert.deepEqual(historyEvidence(cfg, { number: 91, body: "" }), []);
  const patch = historyEvidence(cfg, { number: 912, body: "" })[0];
  assert.equal(patch.commit, hash.slice(0, 12));
  assert.match(patch.verification, /Reproduced/);
});
