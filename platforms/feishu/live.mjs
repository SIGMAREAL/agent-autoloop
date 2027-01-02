import { principal, requireRight } from "@agent-autoloop/platform-core/rbac";
import { messageView, renderA2ui } from "./ui.mjs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { chmodSync } from "node:fs";
import { createHash } from "node:crypto";

export function destination(relay) {
  const ids = relay.chatIds;
  if (Array.isArray(ids)) {
    if (!ids.length && /^ou_[a-zA-Z0-9_]+$/.test(relay.directUser || "")) return ["--user-id", relay.directUser];
    if (ids.length === 1 && !relay.directUser && /^oc_[a-zA-Z0-9]+$/.test(ids[0])) return ["--chat-id", ids[0]];
  }
  throw Error("single_authorized_chat_required");
}

const activity = {
  create_invitations: "生成邀请码",
  business_operation: "核对后台业务",
  search_assets: "查找素材库",
  read_history_image: "查看历史图片",
  bind_invitation_labels: "核对学校和注册人数",
  search_chat_history: "回查相关消息和附件",
  import_chat_sheet: "正在导入并核对在线表格",
  save_history_assets: "正在保存历史附件",
  read_asset: "核对素材原件",
  save_asset: "保存素材",
  get_operations_stats: "汇总运营数据",
  get_new_user_drag_report: "核对开始创建和创建成功人数",
  get_pet_creation_history: "核对宠物创建历史",
  query_production_data: "查询运营数据",
  read_shared_document: "阅读飞书资料",
  read_shared_document_image: "查看表格图片",
  find_issues: "检查重复工单",
  read_issue: "核对已有工单",
  create_issue: "提交工单",
  list_pull_requests: "查询 PR",
  read_video_frames: "查看录屏",
};
function stage(row, run) {
  if (row.state === "local_ping") return ["助手在线", "已收到你的消息，其他任务仍按顺序处理。", "success", true];
  if (row.state === "routing_held") return ["暂未分派", "正在等待恢复", "warning"];
  if (!run) return ["已收到", "等待分派", "info"];
  switch (run.state) {
    case "queued":
      return run.attempts ? ["正在重试", "上次处理未完成", "warning"] : ["正在排队", "等待 Codex 接手", "info"];
    case "claimed":
      return [
        "Codex 处理中",
        row.decision
          ? "正在整理结果"
          : activity[row.tool]
            ? "当前步骤 · " + activity[row.tool]
            : row.searched
              ? "正在核对已有工单"
              : "正在分析你的消息",
        "info",
      ];
    case "unknown":
      return ["暂时失去连接", "还没收到最新进度", "warning"];
    case "cancelled":
      return ["处理已停止", "这次没有完成，请稍后重试", "error", true];
    case "nothing":
      return ["已查看", "无需进一步处理", "muted", true];
    case "done":
      return [
        row.issue ? "已处理工单 #" + row.issue : "已处理",
        row.issue ? "工单详情见回执" : "本次处理已结束",
        "success",
        true,
      ];
    default:
      return ["等待进度", "稍后会自动更新", "muted"];
  }
}

// The channel protocol omits delivery keys. Match only a local card joined to the exact input event and rule.
export class LiveReplies {
  constructor({ stateDir, rule, allowedConversations, progress }, target) {
    if (
      allowedConversations?.length !== 1 ||
      (target && createHash("sha256").update(target).digest("hex") !== allowedConversations[0])
    )
      throw Error("reply_binding_mismatch");
    this.conversation = allowedConversations[0];
    this.rule = rule;
    this.after = progress.afterRow;
    this.inbox = new DatabaseSync(join(stateDir, "feedback.sqlite"), { readOnly: true });
    this.hub = new DatabaseSync(progress.hubDb, { readOnly: true });
    const file = join(stateDir, "live-cards.sqlite");
    this.db = new DatabaseSync(file);
    chmodSync(file, 0o600);
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS live(id TEXT PRIMARY KEY, ref TEXT, started INTEGER, phase TEXT, final INTEGER DEFAULT 0, card INTEGER UNIQUE);CREATE TABLE IF NOT EXISTS cursor(n INTEGER)",
    );
    if (!this.db.prepare("SELECT n FROM cursor").get()) this.db.prepare("INSERT INTO cursor VALUES(?)").run(this.after);
  }
  close() {
    this.hub.close();
    this.inbox.close();
    this.db.close();
  }
  // Recheck every original sender. A model-controlled notice key must never select a more privileged sender.
  canLink(cardId, config) {
    try {
      const events = this.hub
        .prepare("SELECT r.event_id FROM cards c JOIN run_events r ON r.run_id=c.run_id WHERE c.id=? AND c.rule=?")
        .all(cardId, this.rule);
      const source = this.inbox.prepare("SELECT envelope FROM feedback WHERE hub_event=?");
      return (
        events.length > 0 &&
        events.every(({ event_id }) => {
          const messages = source.all(event_id);
          if (messages.length !== 1) return false;
          const { source: actor } = JSON.parse(messages[0].envelope);
          if (actor.conversationId !== this.conversation) return false;
          requireRight(config.access.file, principal(config, actor), "pages");
          return true;
        })
      );
    } catch {
      return false;
    }
  }
  claim(cardId) {
    const match = this.hub.prepare("SELECT key,run_id FROM cards WHERE id=? AND rule=?").get(cardId, this.rule);
    if (!match) return null;
    const id = match.key?.match(/:([0-9a-f]{64})(?:-.*)?$/)?.[1];
    if (!id) return null;
    const candidate = this.db.prepare("SELECT ref,card FROM live WHERE id=?").get(id);
    const event = this.inbox.prepare("SELECT hub_event FROM feedback WHERE id=?").get(id)?.hub_event;
    if (!event || !this.hub.prepare("SELECT 1 FROM run_events WHERE run_id=? AND event_id=?").get(match.run_id, event))
      return null;
    if (!candidate) {
      this.db.prepare("INSERT OR IGNORE INTO live(id,final,card) VALUES(?,1,?)").run(id, cardId);
      return null;
    }
    if (candidate.card && candidate.card !== cardId) return null;
    this.db.prepare("UPDATE live SET final=1,card=? WHERE id=?").run(cardId, id);
    return candidate.ref;
  }
  async tick(send) {
    const cursor = this.db.prepare("SELECT n FROM cursor").get().n;
    for (const row of this.inbox
      .prepare(
        "SELECT rowid,id,json_extract(envelope,'$.source.conversationId') AS conversation FROM feedback WHERE rowid>? ORDER BY rowid LIMIT 50",
      )
      .all(cursor)) {
      if (row.conversation === this.conversation)
        this.db.prepare("INSERT OR IGNORE INTO live(id,started) VALUES(?,?)").run(row.id, Date.now());
      this.db.prepare("UPDATE cursor SET n=?").run(row.rowid);
    }
    let failure;
    for (const item of this.db.prepare("SELECT * FROM live WHERE final=0 ORDER BY started LIMIT 30").all()) {
      const row = this.inbox
        .prepare("SELECT state,hub_event,decision,issue,searched FROM feedback WHERE id=?")
        .get(item.id);
      if (!row) continue;
      // Start at the indexed source event. A runs-first plan scans the entire history for each queued message.
      const run = row.hub_event
        ? this.hub
            .prepare(
              "SELECT r.state,r.attempts FROM run_events e CROSS JOIN runs r ON r.id=e.run_id WHERE e.event_id=? AND r.rule=? ORDER BY r.id DESC LIMIT 1",
            )
            .get(row.hub_event, this.rule)
        : null;
      if (
        run?.state === "claimed" &&
        this.inbox.prepare("SELECT 1 FROM sqlite_master WHERE name='feedback_activity'").get()
      )
        row.tool = this.inbox
          .prepare("SELECT tool FROM feedback_activity WHERE id=? ORDER BY rowid DESC LIMIT 1")
          .get(item.id)?.tool;
      const [title, detail, tone, final] = stage(row, run);
      const age = Math.floor((Date.now() - item.started) / 1000);
      const phase = title + detail + (final ? "" : Math.floor(age / 20));
      if (phase === item.phase) continue;
      if (!item.ref && final && row.state !== "local_ping") {
        this.db.prepare("UPDATE live SET final=1 WHERE id=?").run(item.id);
        continue;
      }
      const step =
        row.state === "local_ping"
          ? undefined
          : final
            ? run?.state === "cancelled"
              ? "stopped"
              : "done"
            : run?.state === "claimed"
              ? "working"
              : "queued";
      const payload = await renderA2ui(
        messageView(title, detail + (age >= 2 ? "  ·  " + age + " 秒" : ""), true, step),
        {
          tone,
          update: true,
        },
      );
      let ref;
      try {
        ref = await send(payload, item.ref, "live-" + item.id.slice(0, 40));
      } catch (error) {
        failure ??= error;
        continue;
      }
      this.db.prepare("UPDATE live SET ref=?,phase=?,final=? WHERE id=?").run(ref, phase, final ? 1 : 0, item.id);
    }
    if (failure) throw failure;
  }
}

// A model controls notice text and keys. Route exclusively by the hub's original authenticated events.
export function memberSubject(db, card, rule, source) {
  const rows = db
    .prepare(
      `SELECT DISTINCT e.subject,e.source,e.type FROM cards c
    JOIN run_events r ON r.run_id=c.run_id LEFT JOIN events e ON e.id=r.event_id
    WHERE c.id=? AND c.rule=?`,
    )
    .all(card, rule);
  const [event] = rows;
  if (
    rows.length !== 1 ||
    event.source !== source ||
    event.type !== "feishu.feedback" ||
    !/^[a-f0-9]{64}$/.test(event.subject)
  )
    throw Error("unbound_member_reply");
  return event.subject;
}
