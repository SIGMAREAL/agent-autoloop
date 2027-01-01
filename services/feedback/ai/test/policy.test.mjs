// Prevent feedback Codex from gaining unrelated tools or reporting completion before durable decisions.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { Inbox } from "../intake.mjs";
import { pathToFileURL, fileURLToPath } from "node:url";

test("feedback Codex preauthorizes only the two approved writes while retaining read-only/no-shell isolation", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "feedback-policy-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fake = join(dir, "codex"),
    config = join(dir, "config.json");
  writeFileSync(fake, "#!/usr/bin/env node\nconsole.log(JSON.stringify(process.argv.slice(2)))\n", { mode: 0o700 });
  writeFileSync(config, JSON.stringify({ codexProgram: fake, model: "example", effort: "high" }), { mode: 0o600 });
  const result = execFileSync(
    process.execPath,
    [new URL("../codex-wrapper.mjs", import.meta.url).pathname, "exec", "--json", "task"],
    {
      env: { ...process.env, PETWINS_FEEDBACK_AI_CONFIG: config },
      encoding: "utf8",
    },
  );
  const args = JSON.parse(result);
  assert.ok(args.includes("--ignore-user-config"));
  assert.ok(args.includes("--ignore-rules"));
  assert.ok(args.includes('sandbox_mode="read-only"'));
  assert.ok(args.includes('approval_policy="never"'));
  assert.ok(args.some((v, i) => v === "--disable" && args[i + 1] === "shell_tool"));
  assert.ok(!args.includes("--trust"));
  assert.ok(args.includes('mcp_servers.feedback.tools.create_issue.approval_mode="approve"'));
  assert.ok(args.includes('mcp_servers.feedback.tools.record_decision.approval_mode="approve"'));
  assert.ok(!args.includes('mcp_servers.feedback.default_tools_approval_mode="approve"'));
  const allow = args.find((v) => v.startsWith("mcp_servers.feedback.enabled_tools="));
  assert.deepEqual(JSON.parse(allow.split("=")[1]).sort(), [
    "create_issue",
    "find_issues",
    "read_context",
    "read_feedback",
    "read_issue",
    "record_decision",
  ]);
  writeFileSync(
    config,
    JSON.stringify({
      codexProgram: fake,
      model: "example",
      effort: "high",
      prRepositoriesFile: join(dir, "private-repos.json"),
      documents: { enabled: true },
      multiIssue: true,
      newUserDrag: { sshHost: "production-example", readonlyRole: "readonly_test" },
      rawProductionData: true,
    }),
    { mode: 0o600 },
  );
  const configured = JSON.parse(
    execFileSync(
      process.execPath,
      [new URL("../codex-wrapper.mjs", import.meta.url).pathname, "exec", "--json", "task"],
      {
        env: { ...process.env, PETWINS_FEEDBACK_AI_CONFIG: config },
        encoding: "utf8",
      },
    ),
  );
  const enabled = configured.find((v) => v.startsWith("mcp_servers.feedback.enabled_tools="));
  assert.ok(JSON.parse(enabled.split("=")[1]).includes("list_pull_requests"));
  assert.ok(JSON.parse(enabled.split("=")[1]).includes("read_shared_document"));
  assert.ok(JSON.parse(enabled.split("=")[1]).includes("read_shared_document_image"));
  assert.ok(JSON.parse(enabled.split("=")[1]).includes("plan_actions"));
  assert.ok(JSON.parse(enabled.split("=")[1]).includes("get_new_user_drag_report"));
  assert.ok(JSON.parse(enabled.split("=")[1]).includes("query_production_data"));
  assert.ok(!configured.some((v) => v.includes("tools.query_production_data.approval_mode")));
  assert.ok(configured.includes('mcp_servers.feedback.tools.plan_actions.approval_mode="approve"'));
  assert.ok(!configured.some((v) => v.includes("tools.read_shared_document.approval_mode")));
  assert.ok(!configured.some((v) => v.includes("tools.read_shared_document_image.approval_mode")));
  assert.ok(
    !configured.some((v) => v.includes("tools.list_pull_requests.approval_mode")),
    "read-only lookup gets no new write approval",
  );
});

test("a successful model exit is not completion until every feedback has a recorded decision", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "feedback-completion-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fake = join(dir, "codex"),
    config = join(dir, "config.json"),
    context = join(dir, "context.json");
  const id = "a".repeat(64),
    conversation = "b".repeat(64),
    inbox = new Inbox(dir, [conversation]);
  t.after(() => inbox.close());
  inbox.accept({
    schema: "petwins.feishu.message.v1",
    deliveryId: id,
    source: { conversationId: conversation },
    message: { type: "text", text: "hello", content: {} },
    attachments: [],
  });
  const stream = [
    { type: "thread.started", thread_id: "thread-example" },
    { type: "turn.started" },
    { type: "item.completed", item: { type: "agent_message", text: "done" } },
    { type: "turn.completed", usage: {} },
  ]
    .map((e) => JSON.stringify(e))
    .join("\n");
  writeFileSync(fake, "#!/usr/bin/env node\nconsole.log(" + JSON.stringify(stream) + ")\n", {
    mode: 0o700,
  });
  writeFileSync(
    config,
    JSON.stringify({
      codexProgram: fake,
      stateDir: dir,
      contextRoot: dir,
      model: "example",
      effort: "high",
    }),
    { mode: 0o600 },
  );
  writeFileSync(
    context,
    JSON.stringify({
      events: [{ type: "feishu.feedback", detail: JSON.stringify({ deliveryId: id }) }],
    }),
  );
  const run = () =>
    execFileSync(
      process.execPath,
      [new URL("../codex-wrapper.mjs", import.meta.url).pathname, "exec", "--json", "task"],
      {
        env: {
          ...process.env,
          PETWINS_FEEDBACK_AI_CONFIG: config,
          AGENT_AUTOLOOP_CONTEXT: context,
        },
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
  let failed;
  assert.throws(run, (error) => {
    failed = error;
    return error.status === 1 && String(error.stderr).includes("feedback_decision_missing");
  });
  assert.equal(JSON.parse(String(failed.stdout).trim().split("\n").at(-1)).type, "turn.failed");
  const app = process.env.AGENT_AUTOLOOP_APP || fileURLToPath(new URL("../../../../", import.meta.url));
  const adapter = (await import(pathToFileURL(join(app, "plugins/codex/agent.ts")))).default;
  const read = adapter.read(String(failed.stdout), 1, String(failed.stderr));
  assert.equal(read.error, "feedback_decision_missing");
  assert.equal(read.session, "thread-example");
  inbox.decide(id, "ignored", "Ordinary conversation");
  const complete = run();
  assert.match(complete, /done/);
  assert.equal(adapter.read(complete, 0, "").error, undefined);
});

test("a completed Codex process stuck in cleanup releases the slot and preserves the final reply", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "feedback-exit-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fake = join(dir, "codex"),
    cfg = join(dir, "cfg.json");
  writeFileSync(
    fake,
    `#!/usr/bin/env node
 console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text:"ok"}}))
 console.log(JSON.stringify({type:"turn.completed",usage:{}}))
 setTimeout(()=>process.exit(9),6500)`,
    { mode: 0o700 },
  );
  writeFileSync(cfg, JSON.stringify({ codexProgram: fake, model: "test", effort: "medium", fastFinish: true }));
  const out = execFileSync(
    process.execPath,
    [fileURLToPath(new URL("../codex-wrapper.mjs", import.meta.url)), "exec", "--json", "task"],
    {
      env: { ...process.env, AGENT_AUTOLOOP_CONTEXT: "", PETWINS_FEEDBACK_AI_CONFIG: cfg },
      encoding: "utf8",
      timeout: 12000,
    },
  );
  assert.match(out, /turn.completed/);
  assert.match(out, /"text":"ok"/);
});

test("a retrying upload keeps progress live and never masks the final download card", async () => {
  const { assetReceipt } = await import("../completion.mjs");
  const { readMessage, resultFrom } = await import("../../../../worker/contract.ts");
  const id = "a".repeat(64);
  const extra = { title: "other", text: "kept", key: "other", fyi: true };
  const card = { title: "已保存", text: "a2ui:" + "f".repeat(64), key: id, fyi: true };
  const fence = "```";
  function message(first, notice) {
    return first + "\n" + fence + "agent-autoloop\n" + JSON.stringify({ notice: [notice, extra] }) + "\n" + fence;
  }
  const first = message("没跑成", { title: "上传失败", text: "请重发", key: id, fyi: true });
  const second = message("完成", card);
  const parse = (text) => {
    const r = resultFrom(readMessage(text), {});
    assert.equal(r.problem, undefined);
    return r.result;
  };
  const retry = parse(assetReceipt(first, new Map([[id, "failed"]]), true));
  assert.equal(retry.outcome, "failed");
  assert.deepEqual(retry.notice, [extra]);
  const success = assetReceipt(second, new Map([[id, "saved"]]), true);
  assert.deepEqual(parse(success).notice, [{ ...card, key: id + "-asset-saved" }, extra]);
  assert.equal(assetReceipt(success, new Map([[id, "saved"]]), true), success);
  assert.equal(assetReceipt(first, new Map(), true), first);
  assert.equal(assetReceipt(first, new Map([[id, "failed"]]), false), first);
  assert.equal(assetReceipt(second, new Map([[id, "partial"]]), true), second);
});

test("a confirmed recall cancels the follow-up without losing a different question's reply", async () => {
  const { withoutRecalled } = await import("../completion.mjs");
  const { readMessage } = await import("../../../../worker/contract.ts");
  const id = "c".repeat(64),
    other = "a".repeat(64);
  const msg = (keys) =>
    "完成\n" +
    "```agent-autoloop" +
    "\n" +
    JSON.stringify({ notice: keys.map((key) => ({ title: "追问", text: "请重发", key, fyi: true })) }) +
    "\n" +
    "```";
  const kept = readMessage(withoutRecalled(msg([id + "-page1", other]), [id, other], new Set([id])));
  assert.deepEqual(
    kept.receipt.notice.map((n) => n.key),
    [other],
  );
  assert.equal(readMessage(withoutRecalled(msg([id]), [id], new Set([id]))).outcome, "nothing");
  assert.equal(withoutRecalled(msg([id]), [id], new Set()), msg([id]));
});

test("a Feishu lookup outage never cancels an answer, an exact deleted message does", async () => {
  const { checkRecalls } = await import("../completion.mjs");
  const ids = [{ id: "d".repeat(64), messageId: "om_test" }];
  const answer = "已处理";
  assert.equal(
    await checkRecalls(answer, ids, {
      get: async () => {
        throw Error("offline");
      },
    }),
    answer,
  );
  assert.equal(
    await checkRecalls(answer, ids, { get: async () => ({ message_id: "om_other", deleted: true }) }),
    answer,
  );
  assert.match(
    await checkRecalls(answer, ids, { get: async () => ({ message_id: "om_test", deleted: true }) }),
    /已撤回/,
  );
});

test("Bug delivery retains read-only diagnostics, exposes redacted issue creation and cannot prepare demo forms", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "bug-policy-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const config = join(dir, "config.json"),
    fake = join(dir, "codex");
  writeFileSync(fake, "#!/usr/bin/env node\nconsole.log(JSON.stringify(process.argv.slice(2)))\n", { mode: 0o700 });
  writeFileSync(
    config,
    JSON.stringify({
      codexProgram: fake,
      model: "example",
      effort: "high",
      multiIssue: true,
      bugGovernance: { mode: "delivery", live: true, diagnostics: {} },
    }),
    { mode: 0o600 },
  );
  const args = JSON.parse(
    execFileSync(
      process.execPath,
      [new URL("../codex-wrapper.mjs", import.meta.url).pathname, "exec", "--json", "task"],
      { env: { ...process.env, PETWINS_FEEDBACK_AI_CONFIG: config }, encoding: "utf8" },
    ),
  );
  const tools = JSON.parse(args.find((v) => v.startsWith("mcp_servers.feedback.enabled_tools=")).split("=")[1]);
  for (const t of ["create_issue", "inspect_bug", "find_issues", "plan_actions"]) assert.ok(tools.includes(t), t);
  assert.ok(!tools.includes("prepare_bug"));
  assert.ok(args.includes('sandbox_mode="read-only"'));
});
