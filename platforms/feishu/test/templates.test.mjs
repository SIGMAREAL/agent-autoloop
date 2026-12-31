// Failure modes: old artifacts lose their design, status bypasses A2UI, or form controls leak into ordinary cards.
import test from "node:test";
import assert from "node:assert/strict";
import { templateFor, messageView, resourceView, reportView } from "@agent-autoloop/a2ui/design";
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
test("a saved pr_list reference from before the shared GitHub layout still renders", async () => {
  const snapshot = {
    title: "未合并 PR · 0 个",
    messages: [
      {
        version: "1.0",
        createSurface: {
          surfaceId: "pr_list",
          catalogId: "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json",
          components: [
            { id: "root", component: "Column", children: ["summary", "empty"] },
            { id: "summary", component: "Text", variant: "caption", text: { "@path": "/summary" } },
            { id: "empty", component: "Text", variant: "body", text: "没有未合并的 PR。" },
          ],
          dataModel: { summary: "已核实 1 个仓库", items: [] },
        },
      },
    ],
  };
  const card = await renderA2ui(snapshot);
  assert.equal(card.body.elements[0].text.content, "已核实 1 个仓库");
});
test("progress shows the actual stage without a guessed completion percentage", async () => {
  const card = await renderA2ui(messageView("处理中", "查询记录", true, "working"));
  assert.match(JSON.stringify(card.body), /已接收.*处理中.*完成/);
  assert.doesNotMatch(JSON.stringify(card.body), /%/);
});
