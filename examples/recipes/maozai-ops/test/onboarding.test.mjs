// Dropped users must not disappear when they never signed in or when they visited the same page twice.
import test from "node:test";
import assert from "node:assert/strict";
import { queryJourney, report } from "../onboarding.mjs";
import { editPlan } from "../data.mjs";
import { viewPlan } from "../../feishu-feedback/ai/view-link.mjs";
const rows = [
  ["inactive", ["entry", "newPet.auth.nickname", "newPet.upload", "newPet.guide", "newPet.upload"], 2, 3],
  [
    "completed",
    ["entry", "newPet.upload", "newPet.classification", "newPet.creation.ready", "adoption.guide.desktop.2"],
    1,
    2,
  ],
  ["ongoing", ["entry"], 1, 1],
  ["quit", ["entry", "completedPetSync.auth.methods"], 1, 1],
  ["inactive", ["entry", "adoption.guide.desktop.1"], 1, 1],
];
test("people, attempts, ongoing and last pages stay distinct across branches and repeated visits", () => {
  const data = report(rows);
  assert.deepEqual(data.totals, { people: 6, attempts: 8, inactive: 3, quit: 1, ongoing: 1, completed: 1 });
  const photo = data.pages.find((p) => p.label === "上传照片");
  assert.equal(photo.reached, 3);
  assert.equal(photo.inactive, 2);
  assert.equal(photo.quit, 0);
  assert.equal(data.pages.find((p) => p.label === "欢迎页").ongoing, 1);
  assert.equal(data.paths.find((x) => x.status === "quit").branch, "同步已有宠物");
  assert.equal(data.paths[0].steps.filter((x) => x === "上传照片").length, 2);
  assert.equal(data.pages.find((x) => x.label === "桌面引导 · 第 2 步").inactive, 1);
  assert.equal(report([]).totals.people, 0);
});
test("a dedicated plan keeps the original audience and never enables account data", () => {
  const p = viewPlan({ onboarding: true }, "oc_ops", true);
  assert.equal(p.source, "onboarding");
  assert.equal(p.detail, false);
  assert.equal(p.period.days, 7);
  assert.equal(editPlan(p, { days: 14 }).period.days, 14);
  assert.throws(() => editPlan(p, { blocks: ["Records"] }));
  assert.throws(() => viewPlan({ onboarding: true, invitationCodes: "configured" }, "oc_ops", true));
});
test("query is prod-only, does not expose identities, validates range and rejects incomplete responses", async () => {
  let sql;
  const call = async (url, o) => {
    sql = JSON.parse(o.body).query.query;
    return Response.json({
      results: [
        ["person", "attempt", "inactive", [[1, 1, "onboarding_state_entered", "newPet.guide"]], "account", 1, 1],
      ],
      hasMore: false,
    });
  };
  const result = await queryJourney("test", { days: 7 }, undefined, call);
  assert.equal(result.totals.people, 1);
  assert.match(sql, /onboarding_started/);
  assert.match(sql, /onboarding_state_entered/);
  assert.match(sql, /environment='prod'/);
  assert.match(sql, /30 MINUTE/);
  assert(!sql.includes("creation_sessions"));
  assert(!JSON.stringify(result).includes("newPet."));
  await assert.rejects(queryJourney("test", { from: "invalid" }, undefined, call));
  await assert.rejects(
    queryJourney("test", { days: 7 }, undefined, async () => Response.json({ results: [], hasMore: true })),
  );
});
test("people who reached the desktop and then went back are not counted as losses before generation", () => {
  const data = report([
    [
      "inactive",
      ["entry", "newPet.upload", "newPet.creation.running", "adoption.guide.desktop.1", "newPet.upload"],
      1,
      1,
    ],
    ["inactive", ["entry", "newPet.upload"], 1, 1],
  ]);
  assert.equal(data.beforeGeneration, 1);
  assert.equal(data.desktopWithoutCompletion, 1);
});

test("historical reports leave late arrivals under observation at the requested cutoff", async () => {
  let sql;
  await queryJourney("test", { from: "2026-12-24", to: "2026-12-24" }, undefined, async (url, o) => {
    sql = JSON.parse(o.body).query.query;
    return Response.json({ results: [] });
  });
  const end = Date.parse("2026-12-25T00:00:00+08:00");
  assert(sql.includes("latest<fromUnixTimestamp64Milli(" + end + ")-INTERVAL 30 MINUTE"));
});
