// Shared upload states previously hid public adoption, inflated photo drop-offs and mixed retries with new creations.
import test from "node:test";
import assert from "node:assert/strict";
import { analyze, journeyReply } from "../onboarding.mjs";
import { editPlan } from "../data.mjs";
import { viewPlan } from "../../feishu-feedback/ai/view-link.mjs";

function attempt(person, steps, status = "inactive", start = 1000) {
  return [
    person,
    String(start),
    status,
    steps.map((s, i) => [start + i * 20, i, ...(typeof s === "string" ? ["onboarding_state_entered", s] : s)]),
    person + "-account",
    start,
    start + steps.length * 20,
  ];
}
const startLogin = ["onboarding_transition", "", "entry:NEW_PET_SELECTED:newPet.auth", "accepted"];
const auth = ["onboarding_transition", "", "newPet.auth:AUTH_SUCCEEDED:newPet.upload", "accepted"];
const upload = "newPet.upload",
  choose = "newPet.officialSelection",
  sync = "completedPetSync.creation.running";
const failure = ["onboarding_error", "newPet.auth", "", "failed", "authentication_failed"];
test("visible public selection and old official transitions never count as photo uploads", () => {
  const d = analyze([
    attempt("p", ["entry", choose, sync, "completedPetSync.creation.ready"], "completed"),
    attempt("o", ["entry", startLogin, auth, upload, sync]),
    attempt("u", ["entry", "newPet.guide", upload, "newPet.guide", upload]),
    attempt("a", ["entry", upload]),
    attempt("x", ["entry", "completedPetSync.detect", "completedPetSync.confirm", sync]),
  ]);
  assert.equal(d.flows.public.totals.people, 2);
  assert.equal(d.flows.public.pages.find((p) => p.label === "选择公共宠物").reached, 2);
  assert.equal(d.flows.new.pages.find((p) => p.label === "上传照片").reached, 1);
  assert.equal(d.flows.existing.totals.people, 1);
  assert.equal(d.unassigned.people, 1);
  assert.equal(
    d.flows.public.pages.some((p) => p.label === "上传照片"),
    false,
  );
  assert(!JSON.stringify(d).includes("-account"));
});
test("historic claims only confirm an adoption in the matching attempt, never all visits by an owner", () => {
  const d = analyze(
    [attempt("p", ["entry", upload, sync]), attempt("o", ["entry", "completedPetSync.detect", sync])],
    [
      { account: "p-account", at: 1030 },
      { account: "o-account", at: 700 },
    ],
  );
  assert.equal(d.flows.public.claimed, 1);
  assert.equal(d.flows.existing.totals.people, 1);
  assert.equal(d.unassigned.people, 0);
});
test("switches and resumes cannot push recovery or sync into the new pet generation step", () => {
  const d = analyze([
    attempt("u", ["entry", "completedPetSync.recovery", "entry", "newPet.intro", "newPet.guide", upload]),
    attempt("v", ["entry", "newPet.profile.name", "newPet.creation.running"]),
    attempt("w", [
      "entry",
      "completedPetSync.detect",
      "incompleteSession.confirm",
      "incompleteSession.creation.running",
      "incompleteSession.creation.ready",
    ]),
  ]);
  assert.equal(d.flows.new.totals.people, 2);
  assert.equal(d.flows.new.pages.find((x) => x.label === "生成中").reached, 1);
  assert.equal(
    d.flows.new.pages.some((x) => x.label.includes("同步")),
    false,
  );
  assert.equal(d.flows.existing.totals.people, 1);
  assert.equal(d.incidents.people, 1);
});
test("prior errors survive retries, completion resolves the outcome, idle alone never creates an error", () => {
  const d = analyze([
    attempt("p", ["entry", failure, failure, "newPet.guide", upload]),
    attempt("p", ["newPet.intro", upload, "newPet.profile.name", "newPet.creation.ready"], "completed", 2000),
    attempt("t", ["newPet.intro", upload]),
    attempt("w", ["completedPetSync.detect", "completedPetSync.creation.failed"]),
    attempt("r", [
      "newPet.intro",
      upload,
      ["onboarding_abandoned", upload, "", "interrupted"],
      ["onboarding_resumed", upload, "", "restored"],
      upload,
    ]),
  ]);
  assert.equal(d.totals.people, 4);
  assert.equal(d.totals.attempts, 5);
  assert.equal(d.flows.new.totals.completed, 1);
  assert.equal(d.incidents.people, 3);
  assert.equal(d.incidents.completed, 1);
  assert.equal(d.incidents.resumed, 1);
  assert.equal(d.incidents.groups.find((x) => x.label === "登录失败").people, 1);
  assert.equal(d.incidents.groups.find((x) => x.label === "登录失败").events, 2);
  assert(!JSON.stringify(d).includes("authentication_failed"));
});
test("the four deep links cannot enable other sources, records, or change audience", () => {
  const p = viewPlan({ onboarding: true }, "scope", true);
  assert.equal(p.detail, false);
  for (const tab of ["new", "existing", "public", "issues"]) {
    const plan = viewPlan({ onboarding: true, onboardingView: tab }, "scope", true);
    assert.equal(plan.onboardingView, tab);
    assert.deepEqual(editPlan(p, { onboardingView: tab }), plan);
    assert.equal(editPlan(plan, { days: 30 }).onboardingView, tab);
  }
  assert.throws(() => editPlan(p, { onboardingView: "raw" }));
  assert.throws(() => viewPlan({ onboarding: true, onboardingView: "raw" }, "scope", true));
  const d = analyze([attempt("u", [choose, sync])]);
  const answer = journeyReply({
    layout: { onboardingView: "public" },
    asOf: "now",
    range: ["a", "b"],
    surface: { createSurface: { dataModel: { Journey: d } } },
  });
  assert.match(answer.summary, /公共宠物/);
  assert.equal(answer.totals.people, 1);
});

for (const version of [2, 3]) {
  test(`v${version} still shares the upload route for public selection and its errors`, () => {
    const x = analyze([
      [
        ...attempt("p", [startLogin, auth, upload, ["onboarding_error", upload, "", "failed", "action_failed"]]),
        version,
      ],
      [...attempt("u", ["newPet.guide", upload]), version],
      [...attempt("unknown", [upload]), version],
      [...attempt("restored", [auth, upload]), version],
    ]);
    assert.equal(x.flows.public.totals.people, 1);
    assert.equal(x.flows.new.totals.people, 1);
    assert.equal(x.incidents.groups[0].routes[0].from, "选择公共宠物");
    assert.equal(x.incidents.groups[0].label, "公共宠物选择失败");
  });
}

test("v4 states outrank old action heuristics and new photo visits do not become adoptions", () => {
  const x = analyze(
    [
      [...attempt("n", [auth, upload]), 4],
      [...attempt("p", [choose, ["onboarding_error", choose, "", "failed", "action_failed"]]), 4],
    ],
    [{ account: "n-account", at: 1025 }],
  );
  assert.equal(x.flows.new.pages[0].label, "上传照片");
  assert.equal(x.flows.public.claimed, 0);
  assert.equal(x.incidents.groups[0].routes[0].from, "选择公共宠物");
});
test("a later verified login or a successful retry closes the earlier incident even when the user leaves again", () => {
  const x = analyze([
    attempt("n", ["entry", failure]),
    attempt("n", ["entry", "completedPetSync.detect", sync], "inactive", 4000),
    attempt("p", ["entry", "completedPetSync.creation.failed"]),
    attempt("p", ["completedPetSync.creation.ready"], "completed", 2000),
    attempt("p", ["entry"], "inactive", 4000),
  ]);
  assert.equal(x.incidents.completed, 1);
  assert.equal(x.incidents.resumed, 1);
  assert.equal(x.incidents.groups.find((g) => g.label === "同步失败").routes[0].status, "completed");
});

test("returning to v1 photo intake from reauthentication or draft restoration cannot become a public adoption", () => {
  const restore = ["onboarding_transition", "", "entry:NEW_PET_INTAKE_RESTORED:newPet.auth", "accepted"];
  const refresh = ["onboarding_transition", "", "newPet.upload:SESSION_EXPIRED:newPet.auth", "accepted"];
  const d = analyze([
    attempt("photo", ["entry", "newPet.guide", upload, refresh, "newPet.auth.methods", auth, upload]),
    attempt("draft", ["entry", restore, "newPet.auth.methods", auth, upload]),
    attempt("alone", [auth, upload]),
    attempt("back", ["entry", "newPet.guide", upload, "entry", startLogin, "newPet.auth.methods", auth, upload]),
  ]);
  assert.equal(d.flows.new.totals.people, 2);
  assert.equal(d.flows.public.totals.people, 1);
  assert.equal(
    d.flows.public.pages.some((x) => x.label === "上传照片"),
    false,
  );
  assert.equal(d.unassigned.ambiguous, 1);
});
test("errors keep their actual visible page and never disclose the supplied raw error", () => {
  const d = analyze([
    attempt("photo", ["newPet.guide", upload, ["onboarding_error", upload, "", "failed", "action_failed"]]),
    attempt("official", [choose, ["onboarding_error", choose, "", "failed", "action_failed"]]),
  ]);
  assert.deepEqual(d.incidents.groups.map((x) => x.label).sort(), ["照片操作失败", "公共宠物选择失败"].sort());
});
