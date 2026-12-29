import { createHash } from "node:crypto";
import { z } from "zod";
import { binding, renderReply } from "../../../../plugins/feishu-replies/channel.ts";
import { run } from "@agent-autoloop/feishu-a2ui/cli";
import { privateData } from "./tools.mjs";
import { digest } from "./governance.mjs";
import { checkTarget } from "./bug-service.mjs";
import { queryProductionData } from "./production-data.mjs";

const safe = z
  .string()
  .trim()
  .min(1)
  .max(220)
  .refine(
    (s) => !privateData(s) && !/[\r\n<>@]|https?:|邀请码|用户ID|设备ID|密钥|密码|\b[A-Za-z0-9_-]{16,}\b/i.test(s),
  );
export const draftFields = {
  deliveryId: z.string().regex(/^[a-f0-9]{64}$/),
  title: safe,
  summary: safe,
  module: safe,
  issue: z.number().int().positive().optional(),
  impact: z.enum(["可继续使用", "无法继续使用"]).optional(),
  environment: safe.optional(),
};
const schema = z.object(draftFields).strict();
const hash = (s) => createHash("sha256").update(s).digest("hex");
const choices = { OK: "确认", JIAYI: "作为另一条用户反馈", THINKING: "用户没说", CrossMark: "取消" };
const options = (d) => ["OK", ...(d.issue ? ["JIAYI"] : []), ...(!d.impact ? ["THINKING"] : []), "CrossMark"];
// Only a literal identifier in the original report can trigger this bounded lookup.
// The model has no SQL tool or access to the operator's own account.
export async function resolveDevice(text, reader, query = queryProductionData) {
  const unknown = { state: "unknown" };
  if (!reader) return unknown;
  const codes = [...text.matchAll(/邀请码[：:\s]*([a-zA-Z0-9]{6,32})(?![a-zA-Z0-9])/g)];
  const users = [...text.matchAll(/(?:用户\s*ID|UID)[：:\s]*([a-z0-9_-]{5,64})(?![a-z0-9_-])/gi)];
  if (codes.length + users.length !== 1) return unknown;
  const target = codes.length
    ? "SELECT DISTINCT public.petwins_invitation_canonical_user(r.user_id) AS uid FROM public.petwins_invitation_codes c JOIN public.petwins_invitation_redemptions r ON r.invitation_code_id=c.id WHERE c.code='" +
      codes[0][1].toUpperCase() +
      "' LIMIT 2"
    : "SELECT id AS uid FROM public.petwins_users WHERE id::text='" + users[0][1] + "' AND deleted_at IS NULL";
  const sql = `WITH affected AS (${target})
  SELECT a.uid::text AS person, e.platform,e.app_version AS version,
    e.properties_json #>> '{session,identity,osVersion}' AS os,
    COALESCE(e.properties_json->>'distribution',e.properties_json #>> '{session,identity,distribution}') AS channel
  FROM affected a LEFT JOIN public.petwins_app_devices d ON d.user_id=a.uid AND d.last_seen_at>=current_timestamp - interval '14 days'
  LEFT JOIN LATERAL (SELECT platform,app_version,properties_json FROM public.petwins_app_analytics_events
    WHERE user_id=a.uid AND device_id=d.device_id AND received_at>=current_timestamp - interval '14 days'
    AND NULLIF(app_version,'') IS NOT NULL ORDER BY received_at DESC LIMIT 1) e ON true`;
  try {
    const { rows, complete } = await query(reader, { sql, limit: 2 });
    if (rows.length > 1 || complete === false) return { state: "ambiguous" };
    const row = rows[0];
    if (!row?.person) return unknown;
    const fields = [row.platform, row.os, row.version, row.channel].filter(
      (v) => typeof v === "string" && /^[\w .()+-]{1,42}$/.test(v) && !privateData(v),
    );
    return { state: "matched", person: digest(["affected", row.person]), environment: fields.join(" · ") };
  } catch {
    return { state: "unavailable" };
  }
}
export class BugConfirmations {
  constructor(inbox, c) {
    this.inbox = inbox;
    this.cfg = c;
    this.db = inbox.db;
    const g = c.bugGovernance;
    if (
      g.live !== false ||
      !["form", "reactions"].includes(g.confirmation.transport) ||
      g.confirmation.preview !== true ||
      c.allowedConversations.length !== 1 ||
      c.allowedConversations[0] !== hash(g.target)
    )
      throw Error("invalid_confirmation_scope");
    this.db.exec(
      `CREATE TABLE IF NOT EXISTS bug_drafts(id TEXT PRIMARY KEY, draft TEXT NOT NULL, reporter TEXT NOT NULL, ref TEXT UNIQUE, outcome TEXT, synced INTEGER DEFAULT 0, poll INTEGER DEFAULT 0, created INTEGER NOT NULL)`,
    );
  }
  async prepare(input, tools) {
    const { deliveryId: id, ...data } = schema.parse(input);
    const row = this.inbox.get(id),
      source = row.envelope.source;
    if (source.conversationId !== this.cfg.allowedConversations[0] || !source.reporterKey || !row.searched)
      throw Error("invalid_confirmation_source");
    if (row.decision === "draft") return row;
    if (row.decision || row.creationState || row.actionPlan.length) throw Error("feedback_already_decided");
    if (data.issue) {
      const found = await tools.readIssue({ issueNumber: data.issue });
      if (found.number !== data.issue || !/^bug[(（:：]/i.test(found.title)) throw Error("invalid_candidate");
    }
    const g = this.cfg.bugGovernance;
    data.device = await resolveDevice(row.envelope.message.text, g.confirmation.reader);
    data.transport = g.confirmation.transport;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db
        .prepare("INSERT INTO bug_drafts(id,draft,reporter,created) VALUES(?,?,?,?)")
        .run(id, JSON.stringify(data), source.reporterKey, Date.now());
      if (
        !this.db
          .prepare("UPDATE feedback SET decision='draft' WHERE id=? AND decision IS NULL AND creation_state IS NULL")
          .run(id).changes
      )
        throw Error("feedback_already_decided");
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
    return { decision: "draft" };
  }
  next() {
    return this.db
      .prepare(
        "SELECT * FROM bug_drafts WHERE synced=0 AND (ref IS NULL OR outcome IS NOT NULL OR poll<=?) ORDER BY outcome IS NULL, poll,created LIMIT 1",
      )
      .get(Date.now());
  }
  sent(id, ref) {
    if (!/^om_[\w-]+$/.test(ref)) throw Error("invalid_card_reference");
    this.db.prepare("UPDATE bug_drafts SET ref=? WHERE id=? AND ref IS NULL").run(ref, id);
  }
  answer(ref, actor, choice, info = {}) {
    const r = this.db.prepare("SELECT * FROM bug_drafts WHERE ref=? AND outcome IS NULL").get(ref);
    if (!r || !/^ou_[\w-]+$/.test(actor) || digest([this.cfg.allowedConversations[0], actor]) !== r.reporter)
      return false;
    const d = JSON.parse(r.draft);
    if (!options(d).includes(choice) || Date.now() - r.created > 86400000) return false;
    const note = info.note?.trim();
    if (note && !safe.safeParse(note).success) return false;
    const outcome = JSON.stringify({
      choice,
      note,
      relation: { same: "同一次反馈", new: "另一位用户也遇到", different: "不同问题" }[info.relation],
      impact: { yes: "可继续使用", no: "无法继续使用", unknown: "用户没说" }[info.impact],
    });
    return Boolean(
      this.db.prepare("UPDATE bug_drafts SET outcome=?,poll=0 WHERE id=? AND outcome IS NULL").run(outcome, r.id)
        .changes,
    );
  }
}
export async function confirmationCard(d, result) {
  const device = d.device;
  const status = { unknown: "未匹配", ambiguous: "多个候选，暂不绑定", unavailable: "查询暂不可用", matched: "已匹配" }[
    device.state
  ];
  const expired = result?.choice === "expired";
  const canceled = expired || result?.choice === "CrossMark";
  const title =
    "【演练】" + (expired ? "已过期" : canceled ? "已取消" : result ? "已确认" : "待确认") + " · " + d.title;
  const impact = result?.impact || d.impact;
  const lines = [
    d.summary,
    "模块 · " + d.module + "　用户 · " + status,
    d.environment && "用户提供 · " + d.environment,
    device.environment && "近期设备记录 · " + device.environment,
    d.issue &&
      "相似工单 · #" + d.issue + "  " + (result?.relation || (result?.choice === "JIAYI" ? "独立反馈" : "待核对")),
    impact && "影响 · " + impact,
    result?.note && "补充 · " + result.note,
  ];
  const card = await renderReply(
    { kind: "notice", rule: "intake", state: "open", text: lines.filter(Boolean).join("\n\n"), title },
    "intake",
  );
  card.config.enable_forward = false;
  card.header.template = canceled ? "grey" : result ? "green" : "blue";
  const plain = (content) => ({ tag: "plain_text", content });
  const add = (content) => card.body.elements.push({ tag: "div", text: plain(content) });
  if (result) {
    if (!canceled) add("提交人已确认 · " + choices[result.choice]);
    add("演练结束，未建单、未计次、未启动修复。");
  } else {
    add("仅提交人可操作 · 本次不建单、不计次、不修复");
    if (d.transport === "reactions") {
      add(
        [
          "点卡片下方表情完成确认",
          "👌 确认现状",
          d.issue && "➕1 另一位用户也遇到",
          !impact && "🤔 用户没说能否继续",
          "❌ 取消",
        ]
          .filter(Boolean)
          .join("　"),
      );
    } else {
      const select = (name, label, pairs) => ({
        tag: "select_static",
        name,
        placeholder: plain(label),
        options: pairs.map(([value, s]) => ({ value, text: plain(s) })),
      });
      const elements = [];
      if (!impact)
        elements.push(
          select("impact", "还能继续操作吗？（选填）", [
            ["yes", "可以"],
            ["no", "不行"],
            ["unknown", "用户没说"],
          ]),
        );
      if (d.issue)
        elements.push(
          select("relation", "与已有工单的关系（选填）", [
            ["same", "同一次反馈"],
            ["new", "另一位用户也遇到"],
            ["different", "不同问题"],
          ]),
        );
      elements.push({ tag: "input", name: "note", max_length: 200, placeholder: plain("修改或补充说明（选填）") });
      for (const [name, label] of [
        ["confirm", "确认提交（演练）"],
        ["cancel", "取消"],
      ])
        elements.push({
          tag: "button",
          form_action_type: "submit",
          name: "ops_bug_" + name,
          type: name === "cancel" ? "default" : "primary",
          text: plain(label),
        });
      card.body.elements.push({ tag: "form", name: "ops_bug", elements });
    }
  }
  return card;
}

export function confirmationConsumer(inbox, c, file) {
  const records = new BugConfirmations(inbox, c);
  const g = c.bugGovernance;
  const reply = binding(file, undefined, false);
  async function reactions(ref, emoji) {
    const args = [
      "im",
      "reactions",
      emoji ? "create" : "list",
      "--profile",
      g.profile,
      "--as",
      "bot",
      "--message-id",
      ref,
      "--json",
      ...(emoji
        ? ["--data", JSON.stringify({ reaction_type: { emoji_type: emoji } })]
        : ["--user-id-type", "open_id", "--page-size", "50"]),
    ];
    const r = JSON.parse(await run([c.cardNotifications.program], args, "", undefined, 10000));
    if (!r.ok || r.identity !== "bot") throw Error("reaction_failed");
    return r.data.items || [];
  }
  const tick = async () => {
    const r = records.next();
    if (!r) return;
    const d = JSON.parse(r.draft);
    const check = reply.active();
    if (check.target[1] !== g.target || check.profile !== g.profile || check.scope !== g.tenantApp)
      throw Error("bug_destination_mismatch");
    const pause = (ms) =>
      inbox.db.prepare("UPDATE bug_drafts SET poll=? WHERE id=? AND outcome IS NULL").run(Date.now() + ms, r.id);
    if (!r.ref || r.outcome) {
      await checkTarget(c);
      const ref = await reply.publish(
        await confirmationCard(d, r.outcome && JSON.parse(r.outcome)),
        r.ref,
        "opsbug-" + r.id.slice(0, 36),
      );
      if (r.outcome) {
        inbox.db.prepare("UPDATE bug_drafts SET synced=1 WHERE id=?").run(r.id);
        return;
      }
      records.sent(r.id, ref);
      if (d.transport === "reactions") {
        for (const emoji of options(d)) await reactions(ref, emoji);
      }
      return;
    }
    const age = Date.now() - r.created;
    if (age > 86400000) {
      inbox.db
        .prepare("UPDATE bug_drafts SET outcome=? WHERE id=? AND outcome IS NULL")
        .run(JSON.stringify({ choice: "expired" }), r.id);
      return;
    }
    if (d.transport === "form") {
      pause(60000);
      return;
    }
    pause(age < 180000 ? 4500 : age < 3600000 ? 30000 : 300000);
    const list = await reactions(r.ref);
    for (const item of list) {
      const op = item.operator;
      if (op?.operator_type === "user" && records.answer(r.ref, op.operator_id, item.reaction_type.emoji_type)) return;
    }
  };
  const respond = (e) => {
    if (e.source?.conversationId !== c.allowedConversations[0] || g.confirmation.transport !== "form")
      throw Error("unauthorized_confirmation");
    const { ref, actor, choice, info } = e;
    if (!records.answer(ref, actor, choice, info)) throw Error("invalid_confirmation");
    return { accepted: true, deliveryId: e.deliveryId };
  };
  return { tick, respond };
}
