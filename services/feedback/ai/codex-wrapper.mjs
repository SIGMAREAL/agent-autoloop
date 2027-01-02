import { quality } from "./quality.mjs";
import { launch } from "./bridge.mjs";
import { granted } from "../../../platforms/core/grants.mjs";
import { readFileSync, writeSync } from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { permissions, driver, bindConfig } from "../../../platforms/core/policy.mjs";
import { verifyDecisions, partialReceipt, assetReceipt, checkRecalls, operationsReceipt } from "./completion.mjs";

const configPath = process.env.PETWINS_FEEDBACK_AI_CONFIG;
if (!configPath) throw new Error("feedback_config_required");
let config = bindConfig(JSON.parse(readFileSync(configPath, "utf8")));
const adapter = permissions(config);
let args = process.argv.slice(2);
const remote = process.env.AGENT_FEEDBACK_PEER
  ? JSON.parse(readFileSync(process.env.AGENT_FEEDBACK_PEER, "utf8"))
  : null;
if (args[0] === "exec") {
  if (config.members)
    config = (await import("./members.mjs")).memberContext(config, process.env.AGENT_AUTOLOOP_CONTEXT);
  // Auth remains in the user's own Codex home; unrelated configuration/tools are not loaded.
  const drafting = Boolean(config.bugGovernance?.confirmation);
  const canLabel = config.operationsDetailChatId && config.operationsStats?.localSchoolLabels;
  const workspace =
    config.library && config.access && config.viewStore
      ? [
          "show_component_library",
          "compose_answer",
          ...(config.access.direct ? ["reply_settings"] : []),
          ...(config.library.groups.length ? ["find_evidence", "read_table", "maintain_table"] : []),
        ]
      : [];
  const options = {
    ...Object.fromEntries(workspace.map((k) => ["mcp_servers.feedback.tools." + k + ".approval_mode", "approve"])),
    ...(!remote?.socket ? { developer_instructions: quality() } : {}),
    model: config.model,
    ...(config.modelCatalog ? { model_catalog_json: config.modelCatalog } : {}),
    model_reasoning_effort: config.effort,
    sandbox_mode: "read-only",
    approval_policy: "never",
    web_search: "disabled",
    "mcp_servers.feedback.command": process.execPath,
    "mcp_servers.feedback.args": [fileURLToPath(new URL("./mcp.mjs", import.meta.url)), "--config", configPath],
    "mcp_servers.feedback.required": true,
    "mcp_servers.feedback.startup_timeout_sec": 30,
    "mcp_servers.feedback.tool_timeout_sec": config.assets?.history ? 780 : 180,
    "mcp_servers.feedback.enabled_tools": [
      ...(config.integrations?.posthog && config.access?.direct
        ? ["service_query", ...(config.viewStore ? ["service_change"] : [])]
        : []),
      ...(config.businessFile && config.access?.direct
        ? [
            "business_catalog",
            "business_operation",
            "create_invitations",
            ...(config.viewStore ? ["invitation_workspace"] : []),
          ]
        : []),
      ...(config.access?.direct && config.development ? ["develop_assistant"] : []),
      ...(config.access?.direct && config.access.directory ? ["manage_access"] : []),
      ...(config.access ? ["my_permissions", ...(config.access.direct ? ["assign_role"] : [])] : []),
      ...(config.assets?.history && config.sheetImport ? ["import_chat_sheet"] : []),
      "read_context",
      ...(config.assets ? ["read_request", "search_assets", "read_asset", "save_asset"] : []),
      ...(config.assets?.history ? ["search_chat_history", "read_history_image", "save_history_assets"] : []),
      "read_feedback",
      ...(config.media?.ffmpegProgram ? ["read_video_frames"] : []),
      "find_issues",
      "read_issue",
      ...(config.prRepositoriesFile ? ["list_pull_requests"] : []),
      ...workspace,
      ...(canLabel && !config.operationsStats.labelTable ? ["bind_invitation_labels"] : []),
      ...(config.operationsStats ? ["get_operations_stats"] : []),
      ...(config.newUserDrag ? ["get_new_user_drag_report"] : []),
      ...(config.rawProductionData && config.newUserDrag?.readonlyRole
        ? ["query_production_data", "get_pet_creation_history"]
        : []),
      ...(config.documents?.enabled ? ["read_shared_document", "read_shared_document_image"] : []),
      ...(config.multiIssue ? ["plan_actions"] : []),
      ...(drafting || config.bugGovernance?.diagnostics ? ["inspect_bug"] : []),
      ...(drafting ? ["prepare_bug"] : granted(config, "issues") ? ["create_issue"] : []),
      "record_decision",
    ],
    ...(config.businessFile && config.access?.direct
      ? {
          "mcp_servers.feedback.tools.business_operation.approval_mode": "approve",
          "mcp_servers.feedback.tools.create_invitations.approval_mode": "approve",
          ...(config.viewStore ? { "mcp_servers.feedback.tools.invitation_workspace.approval_mode": "approve" } : {}),
        }
      : {}),
    ...(config.integrations?.posthog && config.access?.direct && config.viewStore
      ? { "mcp_servers.feedback.tools.service_change.approval_mode": "approve" }
      : {}),
    ...(config.access?.direct && config.development
      ? { "mcp_servers.feedback.tools.develop_assistant.approval_mode": "approve" }
      : {}),
    ...(config.access?.direct && config.access.directory
      ? { "mcp_servers.feedback.tools.manage_access.approval_mode": "approve" }
      : {}),
    ...(config.access?.direct ? { "mcp_servers.feedback.tools.assign_role.approval_mode": "approve" } : {}),
    // Issue writes and optional local task planning have explicit operator authorization.
    ...(config.assets ? { "mcp_servers.feedback.tools.save_asset.approval_mode": "approve" } : {}),
    ...(config.assets ? { "mcp_servers.feedback.tools.search_assets.approval_mode": "approve" } : {}),
    ...(config.assets?.history && config.sheetImport
      ? { "mcp_servers.feedback.tools.import_chat_sheet.approval_mode": "approve" }
      : {}),
    ...(config.assets?.history ? { "mcp_servers.feedback.tools.save_history_assets.approval_mode": "approve" } : {}),
    ...(canLabel ? { "mcp_servers.feedback.tools.bind_invitation_labels.approval_mode": "approve" } : {}),
    ...(granted(config, "issues")
      ? {
          [drafting
            ? "mcp_servers.feedback.tools.prepare_bug.approval_mode"
            : "mcp_servers.feedback.tools.create_issue.approval_mode"]: "approve",
        }
      : {}),
    "mcp_servers.feedback.tools.record_decision.approval_mode": "approve",
    ...(config.multiIssue ? { "mcp_servers.feedback.tools.plan_actions.approval_mode": "approve" } : {}),
    ...(process.env.AGENT_AUTOLOOP_CONTEXT
      ? {
          "mcp_servers.feedback.env.AGENT_AUTOLOOP_CONTEXT": process.env.AGENT_AUTOLOOP_CONTEXT,
        }
      : {}),
  };
  const overrides = Object.entries(options).flatMap(([key, value]) => ["-c", `${key}=${JSON.stringify(value)}`]);
  const disabled = [
    "apps",
    "plugins",
    "remote_plugin",
    "memories",
    "hooks",
    "computer_use",
    "browser_use",
    "browser_use_external",
    "in_app_browser",
    "image_generation",
    "multi_agent",
    "multi_agent_v2",
    "shell_tool",
  ];
  args = [
    "exec",
    "--ignore-user-config",
    "--ignore-rules",
    ...(remote ? args.slice(1, -1) : args.slice(1)),
    ...overrides,
    ...disabled.flatMap((feature) => ["--disable", feature]),
    ...(remote ? [args.at(-1)] : []),
  ];
} else if (
  !(args.length === 2 && args[0] === "login" && args[1] === "status") &&
  !(args.length === 1 && args[0] === "--version")
) {
  throw new Error("feedback_codex_command_not_allowed");
}
if (remote?.socket && args[0] !== "exec") {
  const { poolStatus } = await import("./pool-protocol.mjs");
  const state = await poolStatus(remote.socket);
  console.log(JSON.stringify(state));
  process.exit(state.idle.length + state.busy.length > 0 ? 0 : 1);
}
// The worker keeps the head and tail even if a model produces a very long transcript.
if (remote?.socket) writeSync(1, '{"type":"bridge.guard"}\n');
const bridge = remote && args[0] === "exec" ? launch(remote, args, configPath) : null;
const child = bridge?.child ?? spawn(config.codexProgram, args, { stdio: ["inherit", "pipe", "inherit"] });
const transfers = new Map(),
  recalled = new Set();
let operations;
let cleanup,
  ending = false;
let pendingLine = "",
  lastMessage = "",
  dropping = false;
const stream = bridge?.stdout ?? child.stdout;
stream.setEncoding("utf8");
stream.on("data", (part) => {
  writeSync(1, part);
  for (const [index, fragment] of part.split("\n").entries()) {
    if (index) {
      if (
        !dropping &&
        (pendingLine.includes('"agent_message"') ||
          pendingLine.includes('"get_operations_stats"') ||
          pendingLine.includes('"bind_invitation_labels"') ||
          pendingLine.includes('"turn.') ||
          pendingLine.includes('"request_recalled"') ||
          pendingLine.includes('"save_history_assets"'))
      ) {
        try {
          const event = JSON.parse(pendingLine);
          if (event.type === "item.completed" && event.item?.type === "agent_message") lastMessage = event.item.text;
          const item = event.item;
          if (
            config.operationsStats &&
            event.type === "item.completed" &&
            item?.type === "mcp_tool_call" &&
            item.server === "feedback" &&
            ["get_operations_stats", "bind_invitation_labels"].includes(item.tool) &&
            item.status === "completed" &&
            !item.result?.isError
          ) {
            const stats = JSON.parse(item.result.content[0].text).result;
            // A comparison may have multiple windows. Keep the model's own comparison in that case.
            operations = operations === undefined ? stats : null;
          }
          if (
            event.type === "item.completed" &&
            item?.type === "mcp_tool_call" &&
            item.server === "feedback" &&
            item.tool === "save_history_assets" &&
            item.status === "completed" &&
            !item.result?.isError
          ) {
            const id = item.arguments?.deliveryId;
            const { saved, failed } = JSON.parse(item.result.content[0].text);
            if (/^[a-f0-9]{64}$/.test(id) && Array.isArray(saved) && Array.isArray(failed)) {
              const state = failed.length ? (saved.length ? "partial" : "failed") : "saved";
              transfers.set(id, state);
            }
          }
          if (
            event.type === "item.completed" &&
            item?.type === "mcp_tool_call" &&
            item.server === "feedback" &&
            item.result?.isError &&
            item.result.content?.[0]?.text === "request_recalled"
          )
            recalled.add(item.arguments?.deliveryId);
          if (config.fastFinish && event.type === "turn.completed" && lastMessage && args[0] === "exec") {
            // The CLI may linger after its terminal event. Never interrupt a turn still producing a response.
            clearTimeout(cleanup);
            cleanup = setTimeout(() => {
              ending = child.kill("SIGTERM");
            }, 2000);
          }
          if (event.type === "turn.failed" || event.type === "turn.started") clearTimeout(cleanup);
        } catch {}
      }
      pendingLine = "";
      dropping = false;
    }
    if (!dropping) {
      pendingLine += fragment;
      if (pendingLine.length > 16 * 1024 * 1024) {
        pendingLine = "";
        dropping = true;
      }
    }
  }
});
for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => child.kill(signal));
if (!bridge) child.once("error", () => process.exit(1));
child.once("close", async (code, signal) => {
  if (bridge) code = await bridge.closed;
  clearTimeout(cleanup);
  if (ending && (signal === "SIGTERM" || code === 143)) code = 0;
  if (code === 0 && args[0] === "exec") {
    try {
      const result = verifyDecisions(config, process.env.AGENT_AUTOLOOP_CONTEXT);
      const raw = result.partialResults.length
        ? partialReceipt(config, result.partialResults, lastMessage)
        : operationsReceipt(
            assetReceipt(lastMessage, transfers, Boolean(config.progress)),
            operations,
            result.singleDeliveryId,
          );
      const text = result.requests?.length
        ? await checkRecalls(
            raw,
            result.requests,
            (await driver(adapter.eventType)).historyClient(config.cardNotifications),
            recalled,
          )
        : raw;
      if (text !== lastMessage)
        writeSync(
          1,
          JSON.stringify({
            type: "item.completed",
            item: {
              id: result.partialResults.length ? "feedback-partial" : "feedback-transfer",
              type: "agent_message",
              text,
            },
          }) + "\n",
        );
    } catch {
      // Autoloop's Codex adapter trusts turn.completed even with a later nonzero exit.
      // A terminal failure event preserves the session while making the business failure visible.
      writeSync(
        1,
        JSON.stringify({
          type: "turn.failed",
          error: { message: "feedback_decision_missing" },
        }) + "\n",
      );
      console.error("feedback_decision_missing");
      code = 1;
    }
  }
  if (remote?.socket && (!bridge.pending || (code === 0 && lastMessage))) writeSync(1, '{"type":"bridge.verified"}\n');
  process.exit(code ?? 1);
});
