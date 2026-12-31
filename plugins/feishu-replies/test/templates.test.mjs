// Failure modes: old artifacts lose their design, status bypasses A2UI, or form controls leak into ordinary cards.
import test from "node:test";
import assert from "node:assert/strict";
import { templateFor, messageView, resourceView, reportView } from "../design.mjs";
import { renderA2ui } from "../ui.mjs";
test("historical surface ids retain five template families", () => {
  assert.deepEqual(
    ["reply", "github", "operations", "assets", "sheet", "feedback"].map((id) => templateFor(id).name),
    ["Message", "Entity", "Report", "Resource", "Resource", "Form"],
  );
});
test("a progress update uses the Message caption and status palette", async () => {
  const card = await renderA2ui(messageView("排队", "等待", true), { tone: "warning", update: true });
  assert.equal(card.header.template, "orange");
  assert.equal(card.body.elements[0].text.text_size, "notation");
  assert.equal(card.config.update_multi, true);
});
test("the same primary action keeps report and resource destinations validated", async () => {
  const url = "https://maozai-ops.zhuyuxiang2xpi.workers.dev/v/" + "e".repeat(64);
  const card = await renderA2ui(reportView("数据", "摘要", url));
  assert.equal(card.body.elements[0].behaviors[0].default_url, url);
  await assert.rejects(
    renderA2ui(resourceView("sheet", "表格", [], { label: "查看", url: "https://example.com" })),
    /unsupported_url/,
  );
});
