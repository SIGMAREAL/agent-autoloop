import { owner } from "./issue-routes.mjs";
import { validId } from "../../../platforms/core/policy.mjs";
import { source as platformSource } from "../../../platforms/core/policy.mjs";
import { dailyTable } from "./operations-view.mjs";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, realpathSync } from "node:fs";
import { join, sep } from "node:path";
import { receiptBlock, readMessage } from "../../../worker/contract.ts";

export function verifyDecisions(config, contextPath) {
  if (!contextPath) return { partialResults: [] };
  const path = realpathSync(contextPath);
  if (!path.startsWith(realpathSync(config.contextRoot) + sep)) throw new Error("invalid_context_path");
  const context = JSON.parse(readFileSync(path, "utf8"));
  const ids = (context.events || [])
    .filter((event) => event.type === platformSource(config.eventType).eventType)
    .map((event) => JSON.parse(event.detail).deliveryId);
  if (!ids.length) return { partialResults: [] };
  const db = new DatabaseSync(join(config.stateDir, "feedback.sqlite"), {
    readOnly: true,
  });
  try {
    const partialResults = [],
      requests = [];
    const hasAttempts = db
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='issue_write_attempts'")
      .get();
    for (const id of ids) {
      if (!/^[a-f0-9]{64}$/.test(id || "")) throw new Error("invalid_feedback_id");
      const row = db.prepare("SELECT decision,reason,issue,envelope FROM feedback WHERE id=?").get(id);
      if (!row) throw new Error("feedback_decision_missing");
      if (config.assets?.history && config.cardNotifications?.enabled)
        requests.push({ id, messageId: JSON.parse(row.envelope).source.messageId });
      const actions = config.multiIssue
        ? db.prepare("SELECT * FROM feedback_actions WHERE feedback_id=? ORDER BY rowid").all(id)
        : [];
      const items = actions.length ? actions : [{ ...row, action_key: "", description: "当前反馈" }];
      const completed = [],
        blocked = [];
      for (const item of items) {
        const entry = {
          actionKey: item.action_key,
          description: item.description,
          decision: item.decision,
          issueNumber: item.issue,
          ...(config.issueRoutes && item.issue ? { repository: owner(db, config, id, item.action_key) } : {}),
          reason: item.reason,
        };
        if (item.decision) {
          completed.push(entry);
          continue;
        }
        const failure =
          hasAttempts &&
          db
            .prepare(
              "SELECT state,error FROM issue_write_attempts WHERE feedback_id=? AND action_key=? ORDER BY id DESC LIMIT 1",
            )
            .get(id, item.action_key);
        if (!failure || !["rejected", "uncertain"].includes(failure.state))
          throw new Error(row.decision ? "feedback_action_incomplete" : "feedback_decision_missing");
        blocked.push({ ...entry, outcome: failure.state, diagnostics: JSON.parse(failure.error || "{}") });
      }
      if (blocked.length) partialResults.push({ deliveryId: id, completed, blocked });
      else if (!row.decision) throw new Error("feedback_decision_missing");
    }
    return { partialResults, requests, singleDeliveryId: ids.length === 1 ? ids[0] : undefined };
  } finally {
    db.close();
  }
}

export function partialReceipt(config, partialResults, originalText = "") {
  const ids = new Set(partialResults.map((r) => r.deliveryId));
  let originalNotices = [];
  const block = receiptBlock(originalText);
  if (block) {
    try {
      const receipt = JSON.parse(block.slice(block.indexOf("\n") + 1, block.lastIndexOf("```")));
      if (Array.isArray(receipt.notice))
        originalNotices = receipt.notice.filter(
          (n) => n && typeof n.key === "string" && ![...ids].some((id) => n.key === id || n.key.startsWith(id + "-")),
        );
    } catch {}
  }
  const lines = [];
  for (const result of partialResults) {
    lines.push(
      `已处理 ${result.completed.length}/${result.completed.length + result.blocked.length} 项，${result.blocked.length} 项建单未完成。`,
    );
    for (const item of result.completed) {
      const issue = Number.isSafeInteger(item.issueNumber)
        ? `[#${item.issueNumber}](https://github.com/${item.repository ?? config.repo}/issues/${item.issueNumber})`
        : "";
      const status =
        item.decision === "created"
          ? `已创建 ${issue}`
          : item.decision === "duplicate"
            ? `已有关联 ${issue}`
            : item.decision === "needs_info"
              ? `待补信息：${item.reason || "请补充问题细节"}`
              : "无需建单";
      lines.push(`- ${(item.description || "反馈").slice(0, 100)}：${status}`);
    }
    for (const item of result.blocked) {
      const status =
        item.outcome === "rejected"
          ? "GitHub 明确拒绝了本次创建，可在原因解决后重试"
          : "创建结果尚未确认，保留原请求等待核对，未重复建单";
      const error = item.diagnostics.httpStatus ? `HTTP ${item.diagnostics.httpStatus}；` : "";
      lines.push(
        `- ${(item.description || "反馈").slice(0, 100)}：${status}。${error}${item.diagnostics.message || "原始错误未记录"}`,
      );
    }
  }
  const text = lines.join("\n");
  const notice = {
    title: "反馈部分完成",
    text: text.length <= 3900 ? text : text.slice(0, 3800) + "\n（明细较长，以上仅展示部分；未完成项保留在原反馈中。）",
    key: partialResults[0].deliveryId + "-partial",
    fyi: true,
  };
  return (
    "反馈部分完成，已保留完成项与未完成原因。\n\n```agent-autoloop\n" +
    JSON.stringify({ notice: [...originalNotices, notice] }) +
    "\n```"
  );
}

// A failed run is requeued. A terminal FYI would close the live card and consume the
// hub's once-per-run key before the next attempt can publish the real download.
export function assetReceipt(text, transfers, live) {
  if (!transfers.size || !text) return text;
  const { outcome, receipt } = readMessage(text);
  if (!Array.isArray(receipt?.notice)) return text;
  let changed = false;
  receipt.notice = receipt.notice.filter((n) => {
    if (n?.fyi !== true) return true;
    const state = transfers.get(n.key);
    if (live && outcome === "failed" && state === "failed") {
      changed = true;
      return false;
    }
    if (outcome === "done" && state === "saved") {
      n.key += "-asset-saved";
      changed = true;
    }
    return true;
  });
  return changed ? rewriteReceipt(text, receipt) : text;
}
// A successful query supplies data, not permission to change the model’s final answer.
export function operationsReceipt(text, stats, deliveryId) {
  if (!text || !deliveryId || !stats?.totals || !["daily", "report", "dashboard"].includes(stats.presentation))
    return text;
  const { outcome, receipt } = readMessage(text);
  if (outcome !== "done" || receipt?.notice?.length !== 1) return text;
  const notice = receipt.notice[0];
  if (notice?.key !== deliveryId || notice.fyi !== true) return text;
  if (stats.presentation !== "daily") {
    const cards = stats.uiCards ?? (stats.presentation === "dashboard" && stats.viewCard ? [stats.viewCard] : []);
    if (!cards.length) return text;
    receipt.notice = cards.map((card, i) => ({
      ...card,
      key: i ? deliveryId + "-ops-" + i : deliveryId,
      fyi: true,
    }));
    return rewriteReceipt(text, receipt);
  }
  if (
    typeof notice.text !== "string" ||
    notice.text.startsWith("a2ui:") ||
    /^\s*\|?\s*:?-{3,}:?\s*\|/m.test(notice.text)
  )
    return text;
  if (!stats.daily?.length) return text;
  const { header, lines, total } = dailyTable(stats);
  const note = stats.daily.length > 1 ? "\n\n同一用户可能多天创建宠物，时段人数按用户去重。" : "";
  const intro = notice.text.trimEnd() + "\n\n" + header.join("\n") + "\n";
  let body = intro + lines.join("\n") + note;
  if (body.length > 4000) body = intro + total + "\n\n所选时段较长，表格仅展示去重合计。";
  if (body.length > 4000) return text;
  notice.text = body;
  return rewriteReceipt(text, receipt);
}

function rewriteReceipt(text, receipt) {
  const block = receiptBlock(text);
  const offset = text.lastIndexOf(block);
  const updated = "```agent-autoloop\n" + JSON.stringify(receipt) + "\n```";
  return text.slice(0, offset) + updated + text.slice(offset + block.length);
}

// A lookup failure is not proof of recall. Check the same immutable message IDs just before delivery.
export async function checkRecalls(text, requests, client, known) {
  if (!requests?.length || !text) return text;
  const recalled = new Set(known);
  await Promise.all(
    requests.map(async ({ id, messageId }) => {
      if (recalled.has(id) || !validId("message", messageId)) return;
      try {
        const msg = await client.get(messageId, 5000);
        if (msg?.message_id === messageId && msg.deleted === true) recalled.add(id);
      } catch {}
    }),
  );
  return withoutRecalled(
    text,
    requests.map((r) => r.id),
    recalled,
  );
}
export function withoutRecalled(text, ids, recalled) {
  if (!recalled.size) return text;
  if (ids.length && ids.every((id) => recalled.has(id))) return "没事可做，原消息已撤回。";
  const { receipt } = readMessage(text);
  if (!receipt) return text;
  for (const kind of ["notice", "ask"])
    if (Array.isArray(receipt[kind]))
      receipt[kind] = receipt[kind].filter(
        (n) => ![...recalled].some((id) => n?.key === id || n?.key?.startsWith?.(id + "-")),
      );
  return rewriteReceipt(text, receipt);
}
