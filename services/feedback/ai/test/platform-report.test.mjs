import test from "node:test";
import assert from "node:assert/strict";
import { tools } from "../../../../platforms/core/rbac.mjs";
import { capability, registry } from "../../../../platforms/core/integrations.mjs";
import { incidentIdentity, transitionTrail } from "../incident-context.mjs";
import { realpathSync, mkdtempSync, writeFileSync, existsSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { flushReport } from "../report-archive.mjs";
test("one canonical integration per tool, no implicit permissions", () => {
  for (const [name, right] of Object.entries(tools)) assert.equal(capability(name).right, right);
  assert.equal(capability("find_issues").platform, "github");
  assert.throws(() => capability("constructor"));
  assert.throws(() => registry({ a: { read: "chat" }, b: { read: "bugs" } }));
});
test("bind screenshot to trusted delivery, refuse ambiguous names", () => {
  const body = "正在寻找“咪咪” <!-- petwins-feedback:" + "a".repeat(64) + " -->";
  assert.equal(incidentIdentity(body).petName, "咪咪");
  assert.equal(incidentIdentity(body + " 正在寻找“小虎”").petName, undefined);
  assert.equal(incidentIdentity(body).delivery, "a".repeat(64));
  assert.equal(incidentIdentity("宠物").delivery, undefined);
});
test("only known fields from the correct PostHog time window", async () => {
  const rows = await transitionTrail({ sid: "abc1234567890123", owner: "one", at: 1700000000000 }, async (sql) => {
    assert.match(sql, /distinct_id='one'/);
    return {
      results: [
        [1700000000100, "newPet.creation.failed"],
        [1700000000200, "https:\/\/secret"],
        [1, "newPet.creation.ready"],
      ],
    };
  });
  assert.equal(rows.length, 1);
  assert.match(rows[0], /failed/);
});
test("cleanup requires a durable matching receipt and never follows symlinks", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "evidence-")));
  try {
    const file = join(dir, "page.png"),
      link = join(dir, "copy.png");
    writeFileSync(file, "abc");
    symlinkSync(file, link);
    const entry = { dir, items: [{ name: "page.png", label: "screen" }] };
    await assert.rejects(flushReport(entry, async () => null));
    assert.ok(existsSync(file));
    await assert.rejects(flushReport({ ...entry, items: [{ name: "copy.png" }] }, async (x) => x));
    await flushReport(entry, async (x) => x);
    assert.equal(existsSync(file), false);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});
