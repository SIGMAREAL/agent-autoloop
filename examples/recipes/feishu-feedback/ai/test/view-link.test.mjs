// An assistant-supplied layout cannot choose its destination or smuggle a query or script into a shareable link.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { renderA2ui, loadView } from "@agent-autoloop/feishu-a2ui";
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
  const args = { invitationCodes: "configured", view: { metric: "signups", blocks: ["Ranking", "Records"] } };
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
