// Repeated redemptions, later logins and unreported devices must not inflate registrations or drag success.
import test from "node:test";
import assert from "node:assert/strict";
import { invitationData, activityData, surface } from "../data.mjs";
test("dedup across two codes for the same school and keep late redemptions distinct", () => {
  const signup = { id: "user", code: "A", context: "auth", signup: true, redeemed: "2026-12-28T16:30:00Z" };
  const plan = {
    source: "invitations",
    metric: "signups",
    blocks: ["MetricStrip", "Ranking", "Notes"],
    detail: true,
    group: "school",
  };
  const data = invitationData(
    {
      at: signup.redeemed,
      details: [
        signup,
        { ...signup, code: "B" },
        { ...signup, id: "other", context: "first_pet_bootstrap", signup: false },
      ],
      invitations: [
        { code: "A", found: true },
        { code: "B", found: true },
      ],
    },
    { A: "校一", B: "校一" },
    plan,
  );
  assert.equal(data.totals.signups, 1);
  assert.equal(data.totals.at_creation, 1);
  assert.equal(data.totals.uses, 3);
  assert.equal(data.ranking.length, 1);
  assert.equal(data.ranking[0].signups, 1);
  assert.equal(data.daily[0].date, "2026-12-29");
  const msg = surface(plan, data).createSurface;
  assert.equal(msg.components.length, 4);
  assert(!JSON.stringify(msg).includes('"user"'));
});
test("aggregate views never send the detail rows, and exclude users with later drags from zero-drag results", () => {
  const payload = {
    totals: { newUsers: 1, withDrag: 1, withoutDrag: 0 },
    daily: [{ date: "2026-12-29", newUsers: 1, withoutDrag: 0 }],
    channels: { website: { newUsers: 1, withDrag: 1, withoutDrag: 0 } },
    details: {
      accounts: [{ id: "a", phone: "private", creator: true, dragged: true }],
      sessions: [
        { id: "a", drags: 0 },
        { id: "a", drags: 1 },
      ],
      devices: [],
    },
  };
  const p = {
    source: "activity",
    metric: "withoutDrag",
    detail: false,
    group: "channel",
    blocks: ["MetricStrip", "Ranking"],
  };
  const d = activityData(payload, p);
  assert(!JSON.stringify(d).includes("private"));
  assert.equal(activityData(payload, { ...p, detail: true, blocks: ["Records"] }).records.length, 0);
  const success = activityData(payload, { ...p, metric: "withDrag", detail: true, blocks: ["Records"] });
  assert.equal(success.records.length, 1);
  assert.equal(success.records[0][success.headers.indexOf("创建成功")], "是（拖拽 1 次）");
});
import { editPlan } from "../data.mjs";
import { viewPlan } from "../../feedback/ai/view-link.mjs";
test("an unsupported grouping never changes the modeled metric to creators", () => {
  for (const metric of ["activeUsers", "registrations", "interactingUsers"]) {
    const v = viewPlan({ view: { metric, group: "system" } }, "oc_ops", true);
    assert.equal(v.group, "day");
    assert.equal(editPlan(v, { group: "system" }).metric, metric);
    assert.equal(editPlan(v, { group: "channel" }).group, "day");
  }
});
