// Keep Slack replies on the shared official A2UI contract, including real tables and safe GitHub links.
import test from "node:test";
import assert from "node:assert/strict";
import { renderSlackA2ui } from "../../../../plugins/feishu-replies/slack-ui.mjs";
import { issueCreatedView } from "../../../../plugins/feishu-replies/github-view.mjs";
const view = (text) => ({
  title: "结果",
  messages: [
    {
      version: "1.0",
      createSurface: {
        surfaceId: "test",
        catalogId: "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json",
        components: [
          { id: "root", component: "Column", children: ["text"] },
          { id: "text", component: "Text", text: { "@path": "/text" } },
        ],
        dataModel: { text },
      },
    },
  ],
});
test("Markdown tables render as Slack tables and untrusted mention syntax remains plain", async () => {
  const x = await renderSlackA2ui(view("前文 <@U123>\n\n| 宠物 | 拖拽 |\n|---|---:|\n| reimi | 33 |\n\n后文"));
  const table = x.blocks.find((b) => b.type === "table");
  assert.deepEqual(table.rows[1], [
    { type: "raw_text", text: "reimi" },
    { type: "raw_text", text: "33" },
  ]);
  assert.ok(
    x.blocks.some((b) => b.type === "section" && b.text.type === "plain_text" && b.text.text.includes("<@U123>")),
  );
  assert.ok(x.blocks.some((b) => b.type === "section" && b.text.text === "后文"));
});
test("GitHub cards keep links, author and time on Slack using the same A2UI source", async () => {
  const x = await renderSlackA2ui(
    issueCreatedView("example/app", {
      number: 12,
      title: "例子",
      html_url: "https://github.com/example/app/issues/12",
      state: "open",
      created_at: "2026-12-17T00:00:00Z",
      updated_at: "2026-12-17T01:00:00Z",
      user: {
        login: "alice",
        html_url: "https://github.com/alice",
        avatar_url: "https://avatars.githubusercontent.com/u/123?v=4",
      },
    }),
  );
  const buttons = x.blocks.filter((b) => b.type === "actions").flatMap((b) => b.elements);
  assert.ok(buttons.some((b) => b.url === "https://github.com/example/app/issues/12"));
  assert.ok(JSON.stringify(x).includes("alice"));
  assert.ok(JSON.stringify(x).includes("2026-12-17"));
});
test("unsupported A2UI actions are rejected before any Slack send", async () => {
  const x = view("test");
  x.messages[0].createSurface.components[1] = {
    id: "text",
    component: "Button",
    child: "label",
    action: { functionCall: { "@call": "exec", args: { url: "https://other.example" } } },
  };
  await assert.rejects(() => renderSlackA2ui(x), /unsupported_a2ui_action/);
});
