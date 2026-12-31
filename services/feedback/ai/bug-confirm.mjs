import { check } from "./authorization.mjs";
import { validId } from "../../../platforms/core/policy.mjs";
import { readFileSync } from "node:fs";
import { cardLayout, feedbackForm as form } from "../../../packages/a2ui/design.mjs";
import { saveView } from "@agent-autoloop/a2ui";
import { createHash } from "node:crypto";
import { z } from "zod";
import { driver } from "../../../platforms/core/policy.mjs";
import { privateData } from "./tools.mjs";
import { digest, isBug, priorityLabel, urgency } from "./governance.mjs";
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
  impact: safe.refine(
    (s) => !/^(?:用户没说|用户未说|用户未说明|未知|不清楚|可继续使用|无法继续使用)[。！]?$/.test(s),
    "请说明具体影响，证据不足时填待核实",
  ),
  severity: z.union([z.literal(1), z.literal(3), z.literal(8)]),
  emergency: z.boolean().optional(),
  risk: z.enum(["locked_out", "value_at_risk", "recovered", "ordinary"]).optional(),
  chain: safe.optional(),
  historicalCause: safe.optional(),
  historicalCommit: z
    .string()
    .regex(/^[a-f0-9]{8,40}$/)
    .optional(),
  confidence: z.enum(["unknown", "hypothesis", "confirmed"]),
  environment: safe.optional(),
  cause: safe.optional(),
  next: safe.optional(),
};
const schema = z.object(draftFields).strict();
const hash = (s) => createHash("sha256").update(s).digest("hex");
// Only a literal identifier in the original report can trigger this bounded lookup.
// The model has no SQL tool or access to the operator's own account.
export async function resolveDevice(text, reader, query = queryProductionData, at = Date.now()) {
  const unknown = { state: "unknown" };
  if (!reader || !Number.isSafeInteger(at) || at <= 0 || at > Date.now() + 60000) return unknown;
  const codes = [...text.matchAll(/邀请码[：:\s]*([a-zA-Z0-9]{6,32})(?![a-zA-Z0-9])/g)];
  const users = [...text.matchAll(/(?:用户\s*ID|UID)[：:\s]*([a-z0-9_-]{5,64})(?![a-z0-9_-])/gi)];
  if (codes.length + users.length !== 1) return unknown;
  const target = codes.length
    ? "SELECT DISTINCT public.petwins_invitation_canonical_user(r.user_id) AS uid FROM public.petwins_invitation_codes c JOIN public.petwins_invitation_redemptions r ON r.invitation_code_id=c.id WHERE c.code='" +
      codes[0][1].toUpperCase() +
      "' LIMIT 2"
    : "SELECT id AS uid FROM public.petwins_users WHERE id::text='" + users[0][1] + "' AND deleted_at IS NULL";
  const period =
    " BETWEEN to_timestamp(" +
    at +
    "/1000.0)-interval '24 hours' AND to_timestamp(" +
    at +
    "/1000.0)+interval '2 minutes'";
  const sql = `WITH affected AS (${target}), activity AS (
   SELECT user_id,device_id,platform,app_version,properties_json,received_at,event_type
   FROM public.petwins_app_analytics_events WHERE user_id IN (SELECT uid FROM affected) AND received_at ${period}
  )
  SELECT a.uid::text AS person,e.platform,e.app_version AS version,
    e.properties_json #>> '{session,identity,osVersion}' AS os,
    COALESCE(e.properties_json->>'distribution',e.properties_json #>> '{session,identity,distribution}') AS channel,
    (SELECT count(*) FROM activity WHERE user_id=a.uid AND device_id=e.device_id AND event_type='app.process_started') AS starts,
    (SELECT count(*) FROM activity WHERE user_id=a.uid AND device_id=e.device_id AND event_type='food_bowl.filled') AS feeds,
    (SELECT count(*) FROM public.petwins_creation_events WHERE user_id=a.uid AND device_id=e.device_id AND status='failed' AND created_at ${period}) AS creations,
    (SELECT count(*) FROM public.petwins_travel_sessions WHERE user_id=a.uid AND device_id=e.device_id AND return_at_client_ms BETWEEN ${at}-86400000 AND ${at}) AS travel
  FROM affected a LEFT JOIN LATERAL (SELECT DISTINCT ON (device_id) * FROM activity WHERE user_id=a.uid
   ORDER BY device_id,received_at DESC LIMIT 2) e ON true`;
  try {
    const { rows, complete } = await query(reader, { sql, limit: 2 });
    if (rows.length > 1 || complete === false) return { state: "ambiguous" };
    const row = rows[0];
    if (!row?.person) return unknown;
    const fields = [row.platform, row.os, row.version, row.channel].filter(
      (v) => typeof v === "string" && /^[\w .()+-]{1,42}$/.test(v) && !privateData(v),
    );
    const timeline = [
      ["启动", row.starts],
      ["创建失败", row.creations],
      ["旅行到期", row.travel],
      ["加粮", row.feeds],
    ]
      .filter(([, n]) => Number(n) > 0)
      .map(([key, n]) => key + " " + Number(n) + " 次")
      .join("、");
    return {
      state: "matched",
      person: digest(["affected", row.person]),
      environment: fields.join(" · "),
      version: /^\d+\.\d+\.\d+$/.test(row.version) ? row.version : undefined,
      timeline: timeline ? "同设备近 24 小时 · " + timeline : undefined,
    };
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
      g.confirmation.transport !== "form" ||
      g.confirmation.preview !== true ||
      c.allowedConversations.length !== 1 ||
      c.allowedConversations[0] !== hash(g.target)
    )
      throw Error("invalid_confirmation_scope");
    this.db.exec(
      `CREATE TABLE IF NOT EXISTS bug_drafts(id TEXT PRIMARY KEY, draft TEXT NOT NULL, reporter TEXT NOT NULL, ref TEXT UNIQUE, outcome TEXT, synced INTEGER DEFAULT 0, poll INTEGER DEFAULT 0, created INTEGER NOT NULL)`,
    );
  }
  async prepare(input, tools, evidence) {
    const { deliveryId: id, ...data } = schema.parse(input);
    const row = this.inbox.get(id),
      source = row.envelope.source;
    if (source.conversationId !== this.cfg.allowedConversations[0] || !source.reporterKey || !row.searched)
      throw Error("invalid_confirmation_source");
    if (row.decision === "draft") return row;
    if (row.decision || row.creationState || row.actionPlan.length) throw Error("feedback_already_decided");
    const g = this.cfg.bugGovernance;
    let archived;
    if (data.issue) {
      if (g.historyFile) {
        const history = JSON.parse(readFileSync(g.historyFile, "utf8"));
        if (history.repo !== this.cfg.repo) throw Error("wrong_repository");
        archived = history.cases.find((c) => c.number === data.issue);
      }
      const found = await tools.readIssue({ issueNumber: data.issue });
      if (found.number !== data.issue || !(archived || isBug(found.title) || /^bug（/i.test(found.title)))
        throw Error("invalid_candidate");
    }
    data.device =
      evidence?.device ??
      (await resolveDevice(
        row.envelope.message.text,
        g.confirmation.reader,
        queryProductionData,
        Number(source.createdAt),
      ));
    if (data.impact === "待核实") delete data.impact;
    // Similarity and operator forwards do not constitute independent reports.
    const events = archived?.events ?? [];
    if (evidence?.signals?.length) data.signals = evidence.signals;
    const commits = [...(evidence?.history?.patches || []), ...(evidence?.incident?.patches || [])];
    const patch = commits.find(
      (p) =>
        data.historicalCommit &&
        (p.commit.startsWith(data.historicalCommit) || data.historicalCommit.startsWith(p.commit)),
    );
    if (patch && data.historicalCause) {
      data.historicalCommit = patch.commit;
      if (evidence.incident?.patches.includes(patch)) data.backendIssue = evidence.incident.number;
    } else {
      delete data.historicalCause;
      delete data.historicalCommit;
    }
    if (evidence?.traces?.length)
      data.traces = evidence.traces.slice(-6).map(({ symbol, commit, backend, calls, definitions }) => ({
        symbol,
        commit,
        backend,
        calls: calls.map(({ file, line }) => ({ file, line })),
        definitions: definitions.map(({ file, line }) => ({ file, line })),
      }));
    if (
      data.confidence === "confirmed" &&
      (!data.chain ||
        data.device.state !== "matched" ||
        !evidence?.references?.some((r) => r.ref?.includes("/release/") || r.ref?.startsWith("refs/tags/")))
    )
      data.confidence = "hypothesis";
    // A confirmed service backlog is actionable even if attribution to this individual is unresolved.
    const sources = (data.signals ?? []).flatMap((s) => s.sources ?? []);
    if (data.backendIssue && sources.some((s) => s.affected >= 2)) {
      data.serviceIncident = true;
      data.emergency = true;
    }
    if (data.device.primaryFailure && data.severity === 3) data.severity = 8;
    data.priority = urgency({ impact: data.severity, emergency: data.emergency, risk: data.risk }, events);
    if (evidence?.references?.length) data.references = evidence.references.slice(-4);
    if (data.confidence !== "unknown" && !data.cause) throw Error("missing_cause");
    if (data.cause && !data.references) throw Error("source_evidence_required");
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
    if (!validId("message", ref)) throw Error("invalid_card_reference");
    this.db.prepare("UPDATE bug_drafts SET ref=? WHERE id=? AND ref IS NULL").run(ref, id);
  }
  answer(ref, actor, choice, info = {}) {
    const r = this.db.prepare("SELECT * FROM bug_drafts WHERE ref=? AND outcome IS NULL").get(ref);
    if (!r || !isReporter(this.cfg, r, actor)) return false;
    if (!["confirm", "cancel"].includes(choice) || Date.now() - r.created > 86400000) return false;
    try {
      check(
        this.cfg,
        {
          conversationId: this.cfg.allowedConversations[0],
          actorKey: createHash("sha256").update(actor).digest("hex"),
        },
        "bugs",
      );
    } catch {
      return false;
    }
    const note = info.note?.trim();
    if (note && !safe.safeParse(note).success) return false;
    const outcome = JSON.stringify({
      choice,
      note,
      relation: { same: "同一次反馈", new: "另一位用户也遇到", different: "不同问题" }[info.relation],
      impact: { yes: "当时仍能完成这一步", no: "当时无法完成这一步" }[info.impact],
    });
    return Boolean(
      this.db.prepare("UPDATE bug_drafts SET outcome=?,poll=0 WHERE id=? AND outcome IS NULL").run(outcome, r.id)
        .changes,
    );
  }
}
export function isReporter(config, row, actor) {
  return validId("actor", actor, config.eventType) && digest([config.allowedConversations[0], actor]) === row.reporter;
}
export function confirmationView(d, result) {
  const device = d.device;
  const canceled = result?.choice === "cancel" || result?.choice === "expired";
  const status = result?.choice === "expired" ? "已过期" : canceled ? "已取消" : result ? "已确认" : "待确认";
  const title = "【演练】" + status + " · " + d.title;
  const dataModel = {};
  const { node, children, view } = cardLayout("feedback", title, dataModel);
  const text = (id, content, variant = "body") => {
    dataModel[id] = content;
    return node(id, "Text", { text: { "@path": "/" + id }, ...(variant === "caption" ? { variant } : {}) });
  };
  const pair = (id, label, content) =>
    node(id, "Column", { children: [text(id + "Label", label, "caption"), text(id + "Value", content)] });
  const source = {
    unknown: "未匹配",
    candidate: "匹配到 1 次接回记录",
    ambiguous: "有多条记录，未关联账号",
    matched: "已关联账号",
    unavailable: "暂时无法查询",
  }[device.state];
  // Older receipts stored the absence of a statement as an answer.
  const impact = (result?.impact === "用户没说" ? undefined : result?.impact) || d.impact;
  const layout = [
    ...(d.priority ? [text("priority", "建议优先级 · " + priorityLabel(d.priority.priority))] : []),
    text("summary", d.summary),
    ...(impact ? [text("effect", "影响 · " + impact)] : []),
    node("line", "Divider"),
    node("overview", "Row", {
      children: [
        pair("area", "功能模块", d.module),
        pair("related", "相似工单", d.issue ? "#" + d.issue + " · " + (result?.relation || "待核对") : "未找到"),
      ],
    }),
  ];
  const env = device.environment?.replace(/^macos\b/i, "macOS").replace(/website$/, "官网版");
  layout.push(
    node("facts", "Row", {
      children: [
        pair(
          "login",
          device.login ? "设备最近登录" : device.bound ? "账号绑定" : "用户线索",
          device.login || device.bound || source,
        ),
        pair("env", "设备与版本", env || d.environment || "暂无记录"),
      ],
    }),
  );
  if (d.environment && env) layout.push(text("reported", "用户提供 · " + d.environment));
  if (result?.note) layout.push(text("correction", "补充 · " + result.note));
  const details = [
    device.state === "candidate" && source + "，根据宠物名、时间和失败阶段关联。截图本身未标明账号。",
    device.login &&
      "同一设备最近一次完成" + device.login + "登录" + (device.loginAt ? " · " + device.loginAt + "（北京时间）" : ""),
    device.bound && "当时账号绑定 · " + device.bound,
    device.timeline && "遥测 · " + device.timeline,
    ...new Set(
      (d.signals ?? [])
        .flatMap((s) => s.sources ?? [])
        .filter((s) => s.detail && ["linked", "candidate", "cohort"].includes(s.state))
        .map(
          (s) =>
            (s.state === "linked"
              ? s.level === "direct"
                ? "现场直接原因"
                : "同会话现场"
              : s.state === "candidate"
                ? "候选线索"
                : "同期数据，未关联本人") +
            " · " +
            s.detail,
        ),
    ),
    d.historicalCause &&
      "历史记录" +
        (d.backendIssue ? " · 后端 #" + d.backendIssue : "") +
        " · " +
        d.historicalCommit +
        " · " +
        d.historicalCause,
    d.chain && "代码路径 · " + d.chain,
    d.cause &&
      ({ unknown: "原因待核实", hypothesis: "可能原因", confirmed: "已证实原因" }[d.confidence] || "排查") +
        " · " +
        d.cause,
    d.priority &&
      "优先级依据 · " +
        { 1: "外观问题", 3: "功能受损", 8: "操作受阻" }[d.severity] +
        "（" +
        d.severity +
        " 分）" +
        (d.priority.n
          ? "，近 14 天有效反馈 " + d.priority.n + " 次，系数 ×" + d.priority.multiplier
          : "，未因重复反馈加分") +
        (d.emergency
          ? d.serviceIncident
            ? "，当时存在多账号积压，按服务事故提级，个人关联待核实"
            : "，已证实紧急事件"
          : d.risk === "locked_out" && d.severity === 8
            ? "，反复失败且无法继续使用"
            : d.risk === "value_at_risk"
              ? "，需立即核对资产或关键权益"
              : d.risk === "recovered"
                ? "，后续有恢复线索"
                : ""),
    d.next && "待核实 · " + d.next,
    ...new Set((d.references || []).map((r) => r.file.split("/").pop() + ":" + r.line + " @ " + r.commit)),
  ].filter(Boolean);
  if (details.length)
    layout.push(
      node("evidence", "Modal", {
        trigger: text("show", device.timeline ? "查看遥测和代码排查" : "查看排查依据"),
        content: node("details", "Column", { children: details.map((v, i) => text("e" + i, v)) }),
      }),
    );
  layout.push(node("separator", "Divider"));
  if (result) layout.push(text("result", (canceled ? status : "提交人已确认") + " · 未建单、未计次、未启动修复。"));
  else {
    layout.push(text("warning", "仅提交人可操作 · 本次不建单、不计次、不修复", "caption"));
    const fields = [];
    dataModel[form.name] = {};
    const field = (id, component, label, options) => {
      dataModel[form.name][id] = options ? [] : "";
      fields.push(
        node(id, component, {
          label,
          value: { "@path": "/" + form.name + "/" + id },
          ...(options ? { options: Object.entries(options).map(([value, label]) => ({ value, label })) } : {}),
        }),
      );
    };
    if (!impact) field("impact", "ChoicePicker", "当时这一步能完成吗？（选填）", { yes: "能完成", no: "无法完成" });
    if (d.issue)
      field("relation", "ChoicePicker", "与已有工单的关系（选填）", {
        same: "同一次反馈",
        new: "另一位用户也遇到",
        different: "不同问题",
      });
    field("note", "TextField", "修改或补充说明（选填）");
    for (const [i, name] of form.actions.entries())
      fields.push(
        node(name, "Button", {
          variant: i ? "default" : "primary",
          child: text(name + "Label", i ? "取消" : "确认提交（演练）"),
          action: { event: { name } },
        }),
      );
    layout.push(node(form.name, "Card", { child: node("inputs", "Column", { children: fields }) }));
  }
  children.push(...layout);
  return view();
}

export async function confirmationCard(d, result, dir, page) {
  const view = confirmationView(d, result);
  return (await driver()).renderReply(
    { kind: "notice", rule: "intake", state: "open", text: saveView(dir, view), title: view.title },
    "intake",
    dir,
    undefined,
    form,
    result?.choice === "cancel" || result?.choice === "expired" ? "muted" : result ? "success" : "info",
    undefined,
    page,
  );
}

export function confirmationConsumer(inbox, c, file, binding) {
  const records = new BugConfirmations(inbox, c);
  const g = c.bugGovernance;
  const reply = binding(file, undefined, false);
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
        await confirmationCard(d, r.outcome && JSON.parse(r.outcome), inbox.dir, {
          dir: c.viewStore,
          chat: g.target,
          draft: r.id,
        }),
        r.ref,
        "opsbug-" + r.id.slice(0, 36),
      );
      if (r.outcome) {
        inbox.db.prepare("UPDATE bug_drafts SET synced=1 WHERE id=?").run(r.id);
        return;
      }
      records.sent(r.id, ref);
      return;
    }
    const age = Date.now() - r.created;
    if (age > 86400000) {
      inbox.db
        .prepare("UPDATE bug_drafts SET outcome=? WHERE id=? AND outcome IS NULL")
        .run(JSON.stringify({ choice: "expired" }), r.id);
      return;
    }
    pause(60000);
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
