// An assistant-supplied layout cannot choose its destination or smuggle a query or script into a shareable link.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { renderA2ui, loadView } from "../../../../platforms/feishu/ui.mjs";
import { attachView, loadPlan, savePlan, viewPlan } from "../view-link.mjs";
test("identical plans link to live views, without embedding the last response, PII or model URLs", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "views-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const file = join(dir, "relay.json");
  writeFileSync(file, JSON.stringify({ chatIds: ["oc_ops"] }));
  const config = {
    cardNotifications: { relayConfig: file },
    operationsDetailChatId: "oc_ops",
    viewStore: dir,
    stateDir: dir,
  };
  const args = {
    presentation: "dashboard",
    invitationCodes: "configured",
    view: { metric: "signups", blocks: ["Ranking", "Records"] },
  };
  const first = attachView(config, args, { totals: { signups: 17 }, invitations: [] }, dir);
  const again = attachView(config, args, { totals: { signups: 22 }, invitations: [] }, dir);
  assert.equal(first.viewUrl, again.viewUrl);
  const id = first.viewUrl.split("/").pop();
  const plan = loadPlan(dir, id);
  assert.deepEqual(plan.blocks, ["Ranking", "Records"]);
  assert.equal(plan.source, "invitations");
  assert(!JSON.stringify(plan).includes("17"));
  const card = await renderA2ui(loadView(dir, first.uiCards[0].text));
  assert.equal(card.body.elements.find((x) => x.tag === "button").behaviors[0].default_url, first.viewUrl);
  assert.throws(() => loadPlan(dir, "../relay"));
  const bad = structuredClone(loadView(dir, first.uiCards[0].text));
  bad.messages[0].createSurface.components.find((x) => x.component === "Button").action.functionCall.args.url =
    first.viewUrl + "?next=https://example.org";
  await assert.rejects(renderA2ui(bad));
  const safe = viewPlan({ days: 7, view: { metric: "withDrag", blocks: ["Trend", "Records"] } }, "oc_other", false);
  assert(!safe.blocks.includes("Records"));
  assert.notEqual(savePlan(dir, safe), id);
  assert.throws(() => viewPlan(args, "oc_other", false));
  assert.throws(() => viewPlan({ view: { sql: "secret" } }, "oc_ops", true));
});
test("school activation follow-ups show the filtered drag cohort in Feishu as well as on the linked page", async (t) => {
  const { activationReply } = await import("../view-link.mjs");
  const dir = mkdtempSync(join(tmpdir(), "views-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const result = activationReply(dir, {
    asOf: "2026-12-20 00:01:00",
    range: ["2026-12-19", "2026-12-20"],
    surface: {
      createSurface: {
        dataModel: {
          MetricStrip: { totals: { newUsers: 3, withDrag: 2, withoutDrag: 1 } },
          Records: { metric: "withoutDrag", headers: ["宠物", "创建时间"], records: [["团团", "12 月 19 日"]] },
        },
      },
    },
  });
  assert.equal(result.totals.withoutDrag, 1);
  const ui = JSON.stringify(loadView(dir, result.uiCards[0].text));
  assert.match(ui, /开始创建 3 人，创建成功 2 人，暂未确认 1 人/);
  assert.match(ui, /团团/);
  assert(!JSON.stringify(result).includes("团团"));
});

test("querying with a grouping alone must not persist a page or expose a detail card (#68)", () => {
  const cfg = { viewStore: "unused" };
  for (const presentation of [undefined, "answer", "daily", "report"]) {
    const args = { presentation, view: { metric: "newUsers", group: "channel", blocks: ["MetricStrip", "Notes"] } };
    const card = { title: "运营数据", text: "a2ui:" + "b".repeat(64) };
    const stats = { totals: { newUsers: 2 }, uiCards: [card] };
    const out = attachView(cfg, args, stats, "private");
    assert.equal(out.viewUrl, undefined);
    assert.equal(out.viewCard, undefined);
    assert.equal(out.presentation, presentation ?? "answer");
    assert.deepEqual(out.uiCards, presentation === "report" ? [card] : undefined);
    assert.deepEqual(out.totals, stats.totals);
  }
});

test("table-only activation keeps the authorized breakdown without record fields or a saved page", async () => {
  const { activationReply } = await import("../view-link.mjs");
  for (const group of ["system", "channel", "day"]) {
    const key = { system: "macOS 15", channel: "官网", day: "2027-01-01" }[group];
    const totals = { newUsers: 3, withDrag: 2, withoutDrag: 1 };
    const page = {
      asOf: "2027-01-01 10:00",
      range: ["2027-01-01", "2027-01-01"],
      surface: {
        createSurface: {
          dataModel: {
            MetricStrip: { totals },
            Ranking: { group, metric: "withDrag", ranking: [{ key, ...totals, email: "private@example.test" }] },
          },
        },
      },
    };
    const stats = attachView({}, { presentation: "answer" }, activationReply(undefined, page));
    assert.deepEqual(stats.breakdown, { group, metric: "withDrag", rows: [{ key, ...totals }] });
    assert.deepEqual(stats.totals, totals);
    assert.doesNotMatch(JSON.stringify(stats), /private|uiCards|viewUrl/);
  }
});
