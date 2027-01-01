import { authorizeService, commitService } from "./services.mjs";
import { describe } from "../../../packages/a2ui/operation.mjs";
// The URL identifies a private resource. Neither it nor a callback supplies an actor or a write payload.
import { DatabaseSync } from "node:sqlite";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import { hash, policy, requireRight } from "../../../platforms/core/rbac.mjs";
import { cardLayout, compose, pageSurface } from "../../../packages/a2ui/design.mjs";
import { savePlan, loadPlan, origin } from "../../../packages/a2ui/pages.mjs";
import { saveView } from "@agent-autoloop/a2ui";
import { liveDirectory, manage } from "./manage-access.mjs";
import { publishActors } from "./service-actors.mjs";
import { checkGrant } from "./operation-scope.mjs";
import { performApproved, issueConfirmed, invitationFields } from "./business.mjs";
import { batchUsage } from "./invitation-stats.mjs";

const nonce = () => randomBytes(16).toString("hex");
const inviteBody = z.object(invitationFields(z)).strict();
const accessBody = z
  .object({
    kind: z.enum(["group", "member"]),
    target: z.string().regex(/^[a-f0-9]{64}$/),
    role: z.enum(["member", "operations", "developer", "admin"]).optional(),
    permission: z.string().max(32).optional(),
    mode: z.enum(["deny", "allow", "inherit"]).optional(),
  })
  .strict();
const action = z
  .object({
    op: z.enum(["confirm", "cancel", "preview"]),
    rev: z.string().regex(/^[a-f0-9]{32}$/),
    body: z.unknown().optional(),
  })
  .strict();
export function checkControl(c, r, kind) {
  if (
    !c.access?.direct ||
    r.route !== c.access.route ||
    r.realm !== c.access.realm ||
    r.actor !== r.conversation ||
    c.platform !== r.platform ||
    !["invite", "access", "business", "service"].includes(kind)
  )
    throw Error("access_denied");
  requireRight(c.access.file, r, "pages");
  const v = requireRight(c.access.file, r, kind === "access" ? "configuration" : kind === "service" ? "chat" : kind);
  if (kind === "access" && v.role !== "superadmin") throw Error("access_denied");
}
function database(dir) {
  const db = new DatabaseSync(join(dir, "controls.sqlite"));
  db.exec(
    "PRAGMA busy_timeout=3000;CREATE TABLE IF NOT EXISTS control_readers(id TEXT, proof TEXT, PRIMARY KEY(id,proof));CREATE TABLE IF NOT EXISTS control_events(id TEXT, actor TEXT, op TEXT, result TEXT, at INTEGER);CREATE TABLE IF NOT EXISTS control_history(owner TEXT,change TEXT,at TEXT);CREATE TABLE IF NOT EXISTS controls(id TEXT PRIMARY KEY,rev TEXT NOT NULL,data TEXT NOT NULL,ref TEXT)",
  );
  return db;
}
function read(db, id) {
  const row = db.prepare("SELECT * FROM controls WHERE id=?").get(id);
  if (!row) throw Error("unknown_control");
  return { ...JSON.parse(row.data), id, rev: row.rev, ref: row.ref };
}
function record(db, item, op, result) {
  db.prepare("INSERT INTO control_events VALUES(?,?,?,?,?)").run(item.id, item.owner, op, result, Date.now());
}
function update(db, item, patch) {
  const { id, rev, ref, ...data } = item;
  const next = { ...data, ...patch };
  const n = nonce();
  if (item.isolated) db.prepare("INSERT OR IGNORE INTO control_readers VALUES(?,?)").run(id, hash(rev));
  if (
    !db.prepare("UPDATE controls SET data=?,rev=? WHERE id=? AND rev=?").run(JSON.stringify(next), n, id, rev).changes
  )
    throw Error("stale_control");
  record(db, item, "transition", next.status);
  return { ...next, id, rev: n, ref };
}
function manager(c, r, db, deps) {
  return (args) =>
    manage(
      {
        file: c.access.file,
        events: [{ actor: r, id: hash(nonce()) }],
        db,
        verifiedClick: true,
        directory: deps.directory || ((p) => liveDirectory(c, p)),
        sync: deps.sync || ((a, b) => publishActors(c, a, b)),
      },
      args,
    );
}
async function preview(kind, body, admin) {
  const expires = Date.now() + 600000;
  if (kind === "business" || kind === "service") return { body, status: "pending", expires };
  if (kind === "invite") {
    const fields = inviteBody.parse(body);
    if (fields.prefix) fields.prefix = fields.prefix.toUpperCase();
    return { body: fields, expires, status: "pending" };
  }
  const args = accessBody.parse(body);
  if (!args.role && (!args.mode || !args.permission)) throw Error("invalid_change");
  const { confirm, ...preview } = await admin(args);
  return { preview, confirm, expires, status: "pending" };
}
function codeRows(rows) {
  return rows.map(({ code, maxUses }) => ({ code, maxUses }));
}
async function screen(item, c, r, db, deps) {
  const { id, kind, status, rev, body, expires, preview, focus, notice } = item;
  const current = status === "pending" && Date.now() > expires ? "expired" : status;
  const result = {
    id,
    kind,
    receipt: item.receipt,
    rehearsal: item.rehearsal,
    sandbox: item.sandbox,
    isolated: item.isolated,
    boundChange: item.boundChange,
    status: current,
    rev,
    body,
    expires,
    preview,
    notice,
    focus,
  };
  if (kind === "access") {
    result.matrix = await manager(c, r, db, deps)({});
    if (!item.isolated)
      result.matrix.log = db
        .prepare("SELECT change,at FROM control_history WHERE owner=? ORDER BY rowid DESC LIMIT 60")
        .all(hash(r.realm + r.actor))
        .map((v) => ({ ...JSON.parse(v.change), at: v.at }));
  }
  if (kind === "access" && item.isolated) result.matrix.log = [];
  if (kind === "invite" && !item.rehearsal && !item.isolated)
    result.history = db
      .prepare(
        `SELECT id,json_extract(data,'$.body.batchLabel') AS label,json_extract(data,'$.body.count') AS count,json_extract(data,'$.createdAt') AS at FROM controls WHERE json_extract(data,'$.owner')=? AND json_extract(data,'$.kind')='invite' AND json_extract(data,'$.isolated') IS NULL AND json_extract(data,'$.status')='complete' ORDER BY at DESC LIMIT 100`,
      )
      .all(hash(r.realm + r.actor));
  if (item.codes && item.sandbox) result.batch = { rows: item.codes, unavailable: true };
  else if (item.codes) {
    try {
      result.batch = await (deps.usage || ((codes) => batchUsage(c.operationsStats, codes)))(item.codes);
    } catch {
      result.batch = { rows: item.codes, unavailable: true };
    }
  }
  checkControl(c, r, kind);
  return result;
}
export async function openControl(c, event, kind, args, deps = {}) {
  const r = event.actor;
  checkControl(c, r, kind);
  const id = savePlan(c.viewStore, {
    source: "control",
    ...(event.binding ? { ...event.binding, route: r.route } : {}),
    kind,
    realm: r.realm,
    scope: "dm:" + r.actor,
    key: hash(event.id + JSON.stringify(args)),
  });
  if (event.binding) checkGrant(c, r, loadPlan(c.viewStore, id));
  const db = database(c.viewStore);
  try {
    const admin = manager(c, r, db, deps);
    if (!db.prepare("SELECT 1 FROM controls WHERE id=?").get(id)) {
      const data = { kind, status: "idle", owner: hash(r.realm + r.actor) };
      if (event.binding) data.isolated = true;
      if (event.binding && kind === "access" && (args.role || args.permission)) data.boundChange = true;
      if (kind === "invite" && event.binding && args.sandbox) {
        data.sandbox = true;
        Object.assign(data, await preview(kind, args.sandbox, admin));
      } else if (kind === "invite" && args.rehearsal === true) data.rehearsal = true;
      else if (
        kind === "business" ||
        kind === "service" ||
        (kind === "invite" && args.count) ||
        (kind === "access" && (args.role || args.permission))
      )
        Object.assign(data, await preview(kind, args, admin));
      else if (kind === "access" && args.target) data.focus = (await admin(args)).target.id;
      db.prepare("INSERT OR IGNORE INTO controls(id,rev,data) VALUES(?,?,?)").run(id, nonce(), JSON.stringify(data));
    }
    if (event.requestRef)
      db.prepare("UPDATE operation_requests SET plan=? WHERE k=? AND request=?").run(id, event.requestRef, event.id);
    const saved = read(db, id);
    record(db, saved, "preview", saved.status);
    return await screen(saved, c, r, db, deps);
  } finally {
    db.close();
  }
}
export async function controlRequest(c, r, id, edits, deps = {}) {
  const plan = loadPlan(c.viewStore, id);
  if (plan.source !== "control" || plan.scope !== "dm:" + r.actor || plan.realm !== r.realm)
    throw Error("access_denied");
  checkControl(c, r, plan.kind);
  checkGrant(c, r, plan);
  const db = database(c.viewStore);
  try {
    let item = read(db, id);
    if (item.kind === "service") authorizeService(c, r, item.body.input.action, true);
    if (
      item.kind !== plan.kind ||
      (deps.ref && deps.ref !== item.ref) ||
      (deps.expectedRev &&
        deps.expectedRev !== item.rev &&
        (edits || !db.prepare("SELECT 1 FROM control_readers WHERE id=? AND proof=?").get(id, hash(deps.expectedRev))))
    )
      throw Error("access_denied");
    if (edits && Object.keys(edits).length) {
      const { op, rev, body } = action.parse(edits);
      const admin = manager(c, r, db, deps);
      if (rev !== item.rev || ["running", "uncertain", "complete"].includes(item.status)) throw Error("stale_control");
      if (op === "preview") {
        if (
          item.kind === "business" ||
          item.kind === "service" ||
          (plan.grant && item.kind === "access" && item.boundChange)
        )
          throw Error("stale_control");
        const next = await preview(item.kind, body, admin);
        checkControl(c, r, item.kind);
        item = update(
          db,
          item,
          item.rehearsal
            ? { status: "sample", body: next.body, notice: "下面是样例，不能用于注册。" }
            : { ...next, notice: null },
        );
      } else {
        if (item.rehearsal || body !== undefined || item.status !== "pending" || Date.now() > item.expires)
          throw Error("stale_control");
        if (op === "cancel")
          item = update(db, item, { status: "cancelled", confirm: null, preview: null, notice: "已取消，未执行变更" });
        else {
          item = update(db, item, { status: "running" });
          await globalThis.autoloopPersist?.();
          try {
            if (item.kind === "service") {
              const receipt = await commitService(c, r, item.body);
              item = update(db, item, { status: "complete", receipt, notice: "操作已完成" });
            } else if (item.kind === "business") {
              const receipt = await performApproved(db, c, r, id, item.body);
              item = update(db, item, { status: "complete", receipt, notice: "操作已完成" });
            } else if (item.kind === "access") {
              const change = await admin({ confirm: item.confirm });
              db.prepare("INSERT INTO control_history VALUES(?,?,?)").run(
                item.owner,
                JSON.stringify({
                  id: change.after.id,
                  name: change.after.name,
                  scope: change.scope,
                  action: change.permission
                    ? change.permission + " · " + { allow: "开启", deny: "关闭", inherit: "恢复默认" }[change.mode]
                    : change.before.role + " → " + change.after.role,
                }),
                new Date().toISOString(),
              );
              item = update(db, item, {
                status: plan.grant ? "complete" : "idle",
                confirm: null,
                focus: change.after.id,
                preview: null,
                notice: change.after.name + " 的权限已更新",
              });
            } else {
              const codes = item.sandbox
                ? Array.from({ length: item.body.count }, () => ({
                    code: "测试-" + nonce().slice(0, 10),
                    maxUses: item.body.maxUses,
                  }))
                : deps.issue
                  ? await deps.issue(item.body)
                  : await issueConfirmed(db, c, r, id, item.body);
              item = update(db, item, {
                status: "complete",
                createdAt: new Date().toISOString(),
                codes: codeRows(codes),
                notice: item.sandbox ? "已生成测试码，不能用于注册" : "创建成功",
              });
            }
          } catch (e) {
            const access = item.kind === "access";
            item = update(db, item, {
              status: access && !plan.grant ? "idle" : "uncertain",
              confirm: null,
              preview: null,
              notice:
                item.kind === "service"
                  ? "暂时无法核实变更，请查看最新数据。"
                  : access
                    ? "未能确认变更，请刷新权限后重新预览"
                    : "未能确认创建结果。请核对后台记录，勿重复发码。",
            });
          }
        }
      }
    }
    if (edits?.op) await globalThis.autoloopPersist?.();
    const result = await screen(item, c, r, db, deps);
    if (edits?.op && item.ref && deps.patch) {
      try {
        await deps.patch(item.ref, controlCard(result));
      } catch {
        console.error("control_card_update_failed");
      }
    }
    return result;
  } catch (error) {
    if (edits) record(db, { id, owner: hash(r.realm + r.actor) }, "answer", "rejected");
    throw error;
  } finally {
    db.close();
  }
}
export function controlPage(item) {
  const { matrix, batch, preview, ...meta } = item;
  if (item.boundChange)
    return {
      control: true,
      surface: pageSurface(origin, "controls", ["Notice"], {
        Notice: { id: item.id, kind: item.kind, status: item.status, rev: item.rev, detail: describe(item) },
      }),
    };
  const blocks = {
    Notice:
      item.kind === "business" || item.kind === "service"
        ? { id: item.id, kind: "business", status: item.status, rev: item.rev, detail: describe(item) }
        : meta,
  };
  if (matrix) blocks.AccessMatrix = matrix;
  if (batch) blocks.InvitationBatch = batch;
  else if (item.kind === "invite") blocks.InvitationDraft = item.body || {};
  if (preview) blocks.ChangePreview = preview;
  return { control: true, surface: pageSurface(origin, "controls", Object.keys(blocks), blocks) };
}
export function controlCard(item) {
  const { kind, status, body = {}, matrix, preview, batch, id, rev } = item;
  if (item.rehearsal) {
    const card = cardLayout("reply", "试填邀请码");
    card.children.push(
      card.text("intro", "填个数量和前缀，就能看到示例。示例不能用于注册。"),
      card.link("open_report", "试一试", origin + "/v/" + id, true),
    );
    return card.view();
  }
  const pending = status === "pending",
    invite = kind === "invite";
  if (kind === "service") {
    const detail = describe(item);
    const card = cardLayout("operations", detail.title, { control: id });
    card.children.push(
      card.text("change", detail.rows.map(([k, v]) => k + " · " + v).join("\n")),
      card.link("open_report", detail.link, origin + "/v/" + id, true),
    );
    return card.view();
  }
  const title = invite
    ? (body.batchLabel || "邀请码") +
      (batch ? " · 已创建" : pending ? " · 待确认" : " · " + (status === "cancelled" ? "已取消" : "管理"))
    : pending
      ? (preview?.before.name || "权限变更").slice(0, 80) + " · 权限变更待确认"
      : "成员与群权限";
  const c = cardLayout("operations", title, { control: id });
  const parts = [];
  const table = (headers, rows, align) => {
    if (!rows.length) return;
    parts.push({ component: "DataTable", payload: { headers, rows: rows.slice(0, 20), align } });
    if (rows.length > 20)
      c.children.push(c.text("more", "卡片展示前 20 条，全部 " + rows.length + " 条可在管理页查看", "caption"));
  };
  if (invite && !body.count) {
    if (item.history?.length)
      table(
        ["最近批次", "数量", "创建日期"],
        item.history.map((row) => [
          row.label || "未命名批次",
          String(row.count),
          row.at ? new Date(row.at).toLocaleDateString("zh-CN", { timeZone: "Asia/Shanghai" }) : "—",
        ]),
        ["left", "right", "right"],
      );
    else c.children.push(c.text("start", "还没有创建记录。填写数量、前缀和使用上限，确认后生成邀请码。"));
  }
  if (invite && body.count) {
    const items = [
      { label: "邀请码", value: body.count, unit: "个" },
      { label: "每码可用", value: body.maxUses, unit: "次" },
    ];
    if (Number.isSafeInteger(batch?.signups)) items.push({ label: "去重注册", value: batch.signups, unit: "人" });
    parts.push({ component: "MetricStrip", payload: { items } });
    if (batch) {
      table(
        ["邀请码", "已用 / 上限", "注册人数"],
        batch.rows.map((r) => [r.code, (r.uses ?? "—") + " / " + r.maxUses, String(r.signups ?? "—")]),
        ["left", "right", "right"],
      );
      c.children.push(
        c.text(
          "snapshot",
          batch.unavailable ? "暂未取得用量，可打开批次重查" : "用量为发送时的数据，打开批次可查看最新结果",
          "caption",
        ),
      );
    }
    if (body.prefix || body.note)
      c.children.push(
        c.text(
          "details",
          [body.prefix && "前缀 " + body.prefix, body.note && "备注 " + body.note].filter(Boolean).join(" · "),
        ),
      );
  }
  if (!invite && matrix && !pending) {
    parts.push({
      component: "MetricStrip",
      payload: {
        items: [
          { label: "已接入群", value: matrix.groups.length, unit: "个" },
          { label: "可管理成员", value: matrix.members.length, unit: "人" },
        ],
      },
    });
    const entries = [...matrix.members, ...matrix.groups],
      focus = entries.find((v) => v.id === item.focus);
    if (focus) {
      c.children.push(c.text("selected", focus.name + " · " + (focus.role || "群聊")));
      table(
        ["权限", "当前状态"],
        [...focus.enabled, ...focus.disabled].map((k) => [
          matrix.permissions[k],
          focus.enabled.includes(k) ? "开启" : "关闭",
        ]),
        ["left", "left"],
      );
    } else
      table(
        ["成员 / 群聊", "角色", "已开通"],
        entries.map((v) => [v.name.slice(0, 100), v.role || "群聊", v.enabled.length + " 项"]),
        ["left", "left", "right"],
      );
  }
  if (preview) {
    const { before, after, permission, mode, scope } = preview;
    const rows = permission ? [] : [["角色", before.role, after.role]];
    for (const key of new Set([...before.enabled, ...after.enabled, ...before.disabled])) {
      const from = before.enabled.includes(key),
        to = after.enabled.includes(key);
      if (from !== to || matrix.permissions[key] === permission)
        rows.push([matrix.permissions[key], from ? "开启" : "关闭", to ? "开启" : "关闭"]);
    }
    table(["变更项", "当前", "确认后"], rows, ["left", "left", "left"]);
    c.children.push(
      c.text(
        "what",
        before.name +
          " · " +
          before.id.slice(-8) +
          "\n" +
          scope +
          (permission ? " · " + { allow: "开启", deny: "关闭", inherit: "恢复默认" }[mode] : "") +
          (after.roleOnly?.length ? "\n" + after.roleOnly.join("、") : ""),
      ),
    );
  }
  if (item.notice && !batch) c.children.push(c.text("notice", item.notice));
  if (pending) c.children.push(c.text("expires", "10 分钟内有效，确认后生效", "caption"));
  c.children.push(
    c.link(
      "desk",
      invite ? (batch ? "查看用量、复制与导出" : pending ? "编辑创建参数" : "管理邀请码") : "管理成员与群权限",
      origin + "/v/" + id,
      !pending,
    ),
  );
  const view = compose(c.view(), parts);
  return pending
    ? compose(
        view,
        [{ component: "Decision", payload: { id, rev, label: invite ? "确认创建" : "确认变更" } }],
        c.children.length - 1,
      )
    : view;
}
export async function controlNotice(c, inbox, event, kind, args) {
  const item = await openControl(c, event, kind, args);
  const view = controlCard(item);
  return {
    uiCards: [{ title: view.title, text: saveView(inbox.dir, view) }],
    ...(item.matrix ? { ...item.matrix } : {}),
    status: item.status,
  };
}

export function controlActor(c, subject) {
  return { route: c.access.route, realm: c.access.realm, platform: c.platform, actor: subject, conversation: subject };
}
export async function patcher(c, file, r) {
  const { driver } = await import("../../../platforms/core/policy.mjs");
  const port = await driver(c.eventType);
  return async (ref, view) => {
    const target = port.binding(file, AbortSignal.timeout(18000), false, c.members ? r.actor : undefined);
    const active = target.active();
    if (!ref || hash(active.target[1]) !== r.actor) throw Error("access_denied");
    const card = await port.render(view, { tone: "info", update: true });
    await target.publish(card, ref, "control-" + hash(ref));
  };
}
export function trackActions(start) {
  const pending = new Set();
  const handle = (event) => {
    const { response, work } = start(event);
    const task = work.catch(() => console.error("control_action_failed")).finally(() => pending.delete(task));
    pending.add(task);
    return response;
  };
  handle.drain = () => Promise.all(pending);
  return handle;
}
export function callbackHandler(c, path) {
  return trackActions((e) => {
    const r = controlActor(c, e.source.conversationId);
    const plan = loadPlan(c.viewStore, e.control);
    if (!e.ref || plan.scope !== "dm:" + r.actor || plan.realm !== r.realm || plan.source !== "control")
      throw Error("invalid_control");
    checkControl(c, r, plan.kind);
    checkGrant(c, r, plan);
    const db = database(c.viewStore);
    try {
      const item = read(db, e.control);
      if (item.ref !== e.ref || item.rev !== e.rev || item.status !== "pending" || Date.now() > item.expires)
        throw Error("invalid_control");
    } finally {
      db.close();
    }
    const work = patcher(c, path, r).then((patch) =>
      controlRequest(c, r, e.control, { op: e.choice, rev: e.rev }, { patch, ref: e.ref }),
    );
    return { work, response: { accepted: true, deliveryId: e.deliveryId } };
  });
}

// Only verified, same-sender receipts are imported. No write is ever sent to the invitation API here.
export function importReceipt(c, r, delivery, codes) {
  checkControl(c, r, "invite");
  if (!/^[a-f0-9]{64}$/.test(delivery) || !codes.length || codes.some((v) => !/^[A-Za-z0-9_-]{1,64}$/.test(v.code)))
    throw Error("invalid_receipt");
  const id = savePlan(c.viewStore, {
    source: "control",
    kind: "invite",
    realm: r.realm,
    scope: "dm:" + r.actor,
    key: hash("receipt" + delivery),
  });
  const db = database(c.viewStore);
  try {
    const body = { count: codes.length, maxUses: codes[0].maxUses, batchLabel: codes[0].batchLabel || "" };
    const data = {
      kind: "invite",
      owner: hash(r.realm + r.actor),
      createdAt: codes[0].createdAt,
      status: "complete",
      body,
      codes: codeRows(codes),
    };
    db.prepare("INSERT OR IGNORE INTO controls(id,rev,data) VALUES(?,?,?)").run(id, nonce(), JSON.stringify(data));
    return id;
  } finally {
    db.close();
  }
}
