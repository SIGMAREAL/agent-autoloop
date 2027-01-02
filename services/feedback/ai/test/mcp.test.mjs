// Prevent unrelated tools or missing durable decisions on the real MCP stdio transport.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Inbox } from "../intake.mjs";

test("statistics clients can request periods but never raw SQL, PII filters or per-user reports", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "stats-mcp-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cfg = join(dir, "config.json");
  writeFileSync(
    cfg,
    JSON.stringify({
      stateDir: dir,
      allowedConversations: ["a".repeat(64)],
      repo: "example/app",
      operationsStats: { sshHost: "invalid host", readonlyRole: "readonly_test" },
    }),
    { mode: 0o600 },
  );
  const client = new Client({ name: "stats", version: "1" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [new URL("../mcp.mjs", import.meta.url).pathname, "--config", cfg],
      stderr: "pipe",
    }),
  );
  t.after(() => client.close());
  const { tools } = await client.listTools();
  const tool = tools.find((x) => x.name === "get_operations_stats");
  assert.equal(tool?.annotations.readOnlyHint, true);
  assert.ok(!tools.some((t) => t.name === "bind_invitation_labels"));
  assert.deepEqual(Object.keys(tool.inputSchema.properties).sort(), [
    "days",
    "from",
    "includeActivity",
    "presentation",
    "to",
  ]);
  assert.deepEqual(tool.inputSchema.properties.presentation.enum, ["answer", "daily", "report"]);
  const invalid = await client.callTool({ name: tool.name, arguments: { presentation: "dashboard" } });
  assert.equal(invalid.isError, true);
  assert.ok(!tools.some((x) => ["get_new_user_drag_report", "query_production_data"].includes(x.name)));
  for (const name of ["get_new_user_drag_report", "query_production_data", "get_pet_creation_history"]) {
    const result = await client.callTool({ name, arguments: { sql: "SELECT 1" } });
    assert.equal(result.isError, true);
  }
  const result = await client.callTool({ name: tool.name, arguments: { days: 7, from: "2026-12-22" } });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /invalid_date_range/);
});

test("explicit raw access exposes only a read query and rejects writes before SSH", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "raw-ops-mcp-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cfg = join(dir, "config.json");
  writeFileSync(
    cfg,
    JSON.stringify({
      stateDir: dir,
      contextRoot: dir,
      allowedConversations: ["b".repeat(64)],
      repo: "example/app",
      rawProductionData: true,
      newUserDrag: { sshHost: "invalid host", readonlyRole: "readonly_test" },
    }),
    { mode: 0o600 },
  );
  const client = new Client({ name: "raw-ops-test", version: "1" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [new URL("../mcp.mjs", import.meta.url).pathname, "--config", cfg],
      stderr: "pipe",
    }),
  );
  t.after(() => client.close());
  const { tools } = await client.listTools();
  const history = tools.find((x) => x.name === "get_pet_creation_history");
  assert.equal(history?.annotations.readOnlyHint, true);
  assert.deepEqual(Object.keys(history.inputSchema.properties).sort(), ["minute", "petName"]);
  const tool = tools.find((x) => x.name === "query_production_data");
  assert.equal(tool?.annotations.readOnlyHint, true);
  assert.match(tool.description, /[Cc]ontact disclosure follows trusted rules/);
  assert.doesNotMatch(tool.description, /[Nn]ever expose credentials\/private contacts/);
  assert.deepEqual(Object.keys(tool.inputSchema.properties).sort(), ["limit", "sql"]);
  const result = await client.callTool({ name: tool.name, arguments: { sql: "DELETE FROM public.petwins_users" } });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /read_query_required/);
});

test("operator-enabled operations lookup is read-only and accepts no arbitrary SQL or SSH target", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ops-mcp-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cfg = join(dir, "config.json");
  writeFileSync(
    cfg,
    JSON.stringify({
      stateDir: dir,
      contextRoot: dir,
      allowedConversations: ["b".repeat(64)],
      repo: "example/app",
      newUserDrag: { sshHost: "invalid host" },
    }),
    { mode: 0o600 },
  );
  const client = new Client({ name: "ops-test", version: "1" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [new URL("../mcp.mjs", import.meta.url).pathname, "--config", cfg],
      stderr: "pipe",
    }),
  );
  t.after(() => client.close());
  const { tools } = await client.listTools();
  const tool = tools.find((x) => x.name === "get_new_user_drag_report");
  assert.equal(tool?.annotations.readOnlyHint, true);
  assert.deepEqual(Object.keys(tool.inputSchema.properties).sort(), [
    "channel",
    "from",
    "onlyWithoutDrag",
    "petName",
    "to",
  ]);
  const result = await client.callTool({ name: tool.name, arguments: {} });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /invalid_ops_host/);
});

test("meeting tools bind reads to shared links and retain every planned decision on the real MCP transport", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "meeting-mcp-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const deliveryId = "a".repeat(64),
    conversation = "b".repeat(64),
    url = "https://my.feishu.cn/docx/abcdefghijklmnopqrstuvwxyz1";
  const inbox = new Inbox(dir, [conversation]);
  inbox.accept({
    schema: "petwins.feishu.message.v1",
    deliveryId,
    source: { conversationId: conversation },
    message: { type: "text", text: url, content: {} },
    attachments: [],
  });
  inbox.close();
  const cli = join(dir, "document.mjs");
  writeFileSync(
    cli,
    `console.log(JSON.stringify({ok:true,identity:'bot',data:{document:{content:'# 周会\\n讨论了两个待办'}}}))`,
  );
  const cfg = join(dir, "config.json");
  writeFileSync(
    cfg,
    JSON.stringify({
      stateDir: dir,
      contextRoot: dir,
      allowedConversations: [conversation],
      repo: "example/app",
      multiIssue: true,
      documents: { enabled: true, identity: "bot", profile: "test", command: [process.execPath, cli] },
    }),
    { mode: 0o600 },
  );
  const client = new Client({ name: "meeting-test", version: "1" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [new URL("../mcp.mjs", import.meta.url).pathname, "--config", cfg],
      stderr: "pipe",
    }),
  );
  t.after(() => client.close());
  const { tools } = await client.listTools();
  assert.equal(tools.find((t) => t.name === "read_shared_document")?.annotations.readOnlyHint, true);
  assert.equal(tools.find((t) => t.name === "plan_actions")?.annotations.readOnlyHint, false);
  const denied = await client.callTool({
    name: "read_shared_document",
    arguments: { deliveryId, url: url.replace("abcdefghijklmnopqrstuvwxyz1", "otherdocument") },
  });
  assert.equal(denied.isError, true);
  assert.match(denied.content[0].text, /document_not_shared/);
  const read = await client.callTool({ name: "read_shared_document", arguments: { deliveryId, url } });
  assert.match(read.content[0].text, /两个待办/);
  const planned = await client.callTool({
    name: "plan_actions",
    arguments: {
      deliveryId,
      actions: [
        { key: "one", description: "第一项" },
        { key: "two", description: "第二项" },
      ],
    },
  });
  assert.equal(planned.isError, undefined);
  assert.match(planned.content[0].text, /第一项/);
  for (const actionKey of ["one", "two"]) {
    const result = await client.callTool({
      name: "record_decision",
      arguments: { deliveryId, actionKey, decision: "ignored", reason: "仅需总结" },
    });
    assert.equal(result.isError, undefined);
  }
  const feedback = await client.callTool({ name: "read_feedback", arguments: { deliveryId } });
  const row = JSON.parse(feedback.content[0].text);
  assert.equal(row.decision, "ignored");
  assert.equal(row.actionPlan.length, 2);
});

test("real MCP transport exposes only feedback and Issue tools, never code or Feishu writes", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "feedback-mcp-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const conversation = "b".repeat(64),
    deliveryId = "a".repeat(64);
  const inbox = new Inbox(dir, [conversation]);
  inbox.accept({
    schema: "petwins.feishu.message.v1",
    deliveryId,
    source: { conversationId: conversation },
    message: { type: "text", text: "hello", content: {} },
    attachments: [],
  });
  inbox.close();
  const cfg = join(dir, "config.json");
  const context = join(dir, "context.json");
  writeFileSync(
    context,
    JSON.stringify({
      events: [{ detail: JSON.stringify({ deliveryId }) }],
      answers: [],
    }),
  );
  writeFileSync(
    cfg,
    JSON.stringify({
      stateDir: dir,
      contextRoot: dir,
      allowedConversations: [conversation],
      repo: "example/repo",
    }),
    { mode: 0o600 },
  );
  const client = new Client({ name: "feedback-test", version: "1" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [new URL("../mcp.mjs", import.meta.url).pathname, "--config", cfg],
    env: { AGENT_AUTOLOOP_CONTEXT: context },
    stderr: "pipe",
  });
  await client.connect(transport);
  t.after(() => client.close());
  const listed = await client.listTools();
  assert.deepEqual(listed.tools.map((t) => t.name).sort(), [
    "create_issue",
    "find_issues",
    "read_context",
    "read_feedback",
    "read_issue",
    "record_decision",
  ]);
  const current = await client.callTool({
    name: "read_context",
    arguments: {},
  });
  assert.equal(JSON.parse(JSON.parse(current.content[0].text).result.events[0].detail).deliveryId, deliveryId);
  const feedback = await client.callTool({
    name: "read_feedback",
    arguments: { deliveryId },
  });
  assert.equal(JSON.parse(feedback.content[0].text).message.text, "hello");
  const decision = await client.callTool({
    name: "record_decision",
    arguments: {
      deliveryId,
      decision: "ignored",
      reason: "ordinary conversation",
    },
  });
  assert.equal(decision.isError, undefined);
});

test("configured PR lookup is read-only and refuses repositories outside the private allowlist", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "feedback-pr-mcp-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const repos = join(dir, "repos.json"),
    cfg = join(dir, "config.json");
  writeFileSync(repos, JSON.stringify(["example/app"]), { mode: 0o600 });
  writeFileSync(
    cfg,
    JSON.stringify({
      stateDir: dir,
      contextRoot: dir,
      allowedConversations: ["b".repeat(64)],
      repo: "example/app",
      prRepositoriesFile: repos,
    }),
    { mode: 0o600 },
  );
  const client = new Client({ name: "pr-test", version: "1" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [new URL("../mcp.mjs", import.meta.url).pathname, "--config", cfg],
    stderr: "pipe",
  });
  await client.connect(transport);
  t.after(() => client.close());
  const { tools } = await client.listTools();
  const query = tools.find((tool) => tool.name === "list_pull_requests");
  assert.ok(query, "the configured read-only PR query must be available");
  assert.equal(query.annotations.readOnlyHint, true);
  const result = await client.callTool({ name: "list_pull_requests", arguments: { repository: "other/private" } });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /unauthorized_repository/);
});

test("only an opted-in history receiver may offer Excel conversion and cannot take a destination or file path", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "sheet-capabilities-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const keyFile = join(dir, "asset-key");
  writeFileSync(keyFile, "ma_" + "x".repeat(43), { mode: 0o600 });
  for (const sheetImport of [false, true]) {
    const cfg = join(dir, "config.json");
    writeFileSync(
      cfg,
      JSON.stringify({
        stateDir: dir,
        contextRoot: dir,
        allowedConversations: ["b".repeat(64)],
        repo: "example/app",
        sheetImport,
        assets: { keyFile, history: true },
        cardNotifications: { program: "/no-cli", profile: "test" },
      }),
      { mode: 0o600 },
    );
    const client = new Client({ name: "sheet-ops", version: "1" });
    try {
      await client.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: [new URL("../mcp.mjs", import.meta.url).pathname, "--config", cfg],
        }),
      );
      const listed = (await client.listTools()).tools;
      const imageTool = listed.find((t) => t.name === "read_history_image");
      assert.equal(imageTool?.annotations.readOnlyHint, true);
      const tool = listed.find((t) => t.name === "import_chat_sheet");
      assert.equal(Boolean(tool), sheetImport);
      if (tool) {
        assert.deepEqual(Object.keys(tool.inputSchema.properties).sort(), ["deliveryId", "ref"]);
        const answer = await client.callTool({
          name: "import_chat_sheet",
          arguments: { deliveryId: "d".repeat(64), ref: "f".repeat(64) },
        });
        assert.equal(answer.isError, true);
        assert.equal(answer.content[0].text, "history_search_required");
      }
    } finally {
      await client.close();
    }
  }
});

test("the operations group can ask for invitation attribution without arbitrary database access", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "invite-schema-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cfg = join(dir, "config.json");
  writeFileSync(
    cfg,
    JSON.stringify({
      stateDir: dir,
      repo: "example/app",
      allowedConversations: ["a".repeat(64)],
      operationsDetailChatId: "oc_test",
      operationsStats: { localSchoolLabels: true, sshHost: "invalid host", readonlyRole: "readonly_test" },
    }),
    { mode: 0o600 },
  );
  const client = new Client({ name: "ops-invites", version: "1" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [new URL("../mcp.mjs", import.meta.url).pathname, "--config", cfg],
      stderr: "pipe",
    }),
  );
  t.after(() => client.close());
  const { tools } = await client.listTools();
  const tool = tools.find((x) => x.name === "get_operations_stats");
  assert.ok(tool.inputSchema.properties.invitationCodes);
  const bind = tools.find((t) => t.name === "bind_invitation_labels");
  assert.equal(bind.annotations.readOnlyHint, false);
  const other = await client.callTool({
    name: bind.name,
    arguments: { deliveryId: "d".repeat(64), schools: [{ code: "TEST1234", school: "甲大学" }] },
  });
  assert.equal(other.isError, true);
  assert.match(other.content[0].text, /invalid_detail_scope/);
  assert.equal(tool.annotations.readOnlyHint, true);
  assert.ok(!tools.some((x) => x.name === "query_production_data"));
  const result = await client.callTool({ name: tool.name, arguments: { invitationCodes: "configured" } });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /invalid_detail_scope/);
});
