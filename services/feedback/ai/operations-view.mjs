import { validId } from "../../../platforms/core/policy.mjs";
import { source as platformSource } from "../../../platforms/core/policy.mjs";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { metrics, saveView, reportView } from "@agent-autoloop/a2ui";
import {
  creationResult,
  creationSummary,
  creationFields,
  channelCode,
  channelName,
  local,
  systemVersion,
} from "./new-user-drag.mjs";

// The operator pins the destination. Neither a tool argument nor a sender can opt in.
export function detailDestination(config, readContext, inbox) {
  const chat = config.operationsDetailChatId;
  if (!chat) return;
  const relay = config.cardNotifications;
  if (!validId("detail", chat, config.eventType) || config.members || !relay?.enabled)
    throw Error("invalid_detail_scope");
  const target = JSON.parse(readFileSync(relay.relayConfig, "utf8"));
  const digest = createHash("sha256").update(chat).digest("hex");
  const events = readContext().events.filter((e) => e.type === platformSource(config.eventType).eventType);
  if (
    target.directUser ||
    target.chatIds?.length !== 1 ||
    target.chatIds[0] !== chat ||
    config.allowedConversations?.length !== 1 ||
    config.allowedConversations[0] !== digest ||
    !events.length ||
    !events.every((e) => inbox.get(JSON.parse(e.detail).deliveryId).envelope.source.conversationId === digest)
  )
    throw Error("invalid_detail_scope");
  return config.stateDir;
}

const cell = (v) =>
  String(v == null || v === "" ? "未提供" : v)
    .replaceAll("\\", "\\\\")
    .replaceAll("|", "\\|")
    .replace(/\p{Cc}+/gu, " ");
const row = (values) => "| " + values.map(cell).join(" | ") + " |";
const when = (v) => (v ? local(v) : "无");

export function reportTable(label, headers, rows) {
  return { label, header: [row(headers), row(headers.map(() => "---"))], lines: rows.map(row) };
}

function tables(stats, { accounts, sessions, devices }) {
  const numbers = new Map(accounts.map((a, i) => [a.id, i + 1]));
  const daily = dailyTable(stats);
  const sections = [{ label: "每日人数 · 同一人跨天去重", ...daily }];
  const add = (label, headers, rows) => {
    if (rows.length) sections.push(reportTable(label + " · " + rows.length + " 条", headers, rows));
  };
  add(
    "账号 · 按序号关联下表",
    ["序号", "昵称", "所属人群", metrics.withDrag, "手机号", "邮箱", "注册时间", "登录方式", "用户 ID"],
    accounts.map((a) => [
      numbers.get(a.id),
      a.name,
      a.creator
        ? a.registration
          ? "新注册并开始创建"
          : "此前注册并开始创建"
        : a.registration
          ? "新注册未开始创建"
          : "其他活跃或互动",
      a.creator ? (a.dragged ? "是" : metrics.withoutDrag) : "未创建",
      a.phone,
      a.email,
      when(a.registered),
      a.provider,
      a.id,
    ]),
  );
  add(
    "宠物创建 · 每次创建后统计到时段结束，同设备的多次创建会有重叠",
    [
      "序号",
      "宠物",
      "创建时间",
      metrics.withDrag,
      "最后拖拽",
      "添粮次数",
      "种类",
      "品种",
      "创建状态",
      "设备 ID",
      "本地宠物 ID",
      "创建会话 ID",
    ],
    sessions.map((s) => [
      numbers.get(s.id),
      s.pet,
      when(s.created),
      creationResult(s.drags),
      when(s.lastDrag),
      s.feeds,
      s.species,
      s.breed,
      s.status,
      s.device,
      s.petId,
      s.session,
    ]),
  );
  add(
    "设备行为 · 整个时段，运行包含启动、打开、唤起和心跳",
    [
      "序号",
      "系统版本",
      "APP",
      "渠道",
      "运行次数",
      "最后运行",
      "拖拽次数",
      "最后拖拽",
      "添粮次数",
      "最后添粮",
      "设备 ID",
    ],
    devices.map((d) => [
      numbers.get(d.id),
      systemVersion(d.os || "未上报", d.platform),
      d.app || "未上报",
      channelName(channelCode(d.channel)),
      d.active,
      when(d.lastActive),
      d.drags,
      when(d.lastDrag),
      d.feeds,
      when(d.lastFeed),
      d.device,
    ]),
  );
  return sections;
}

// Budget for the native JSON columns and row keys, not just the Markdown source.
function pages(sections) {
  const pages = [];
  let page = [],
    remaining = 0;
  for (const { label, header, lines } of sections) {
    const columns = header[0].split("|").length - 2;
    const overhead = 400 + columns * 160;
    let table;
    for (const line of lines) {
      const bytes = Buffer.byteLength(JSON.stringify(line)) + columns * 11 + 8;
      if (bytes + overhead > 27500) throw Error("operations_detail_row_too_large");
      if (remaining < bytes + (table ? 0 : overhead)) {
        page = [];
        pages.push(page);
        remaining = 27500;
        table = null;
      }
      if (!table) {
        table = ["**" + label + "**", ...header];
        page.push(table);
        remaining -= overhead;
      }
      table.push(line);
      remaining -= bytes;
    }
  }
  if (pages.length > 10) throw Error("operations_detail_range_too_large");
  return pages;
}

// Keep personal fields in the existing per-conversation A2UI store, out of model transcripts.
export function operationsCards(dir, stats, details) {
  const t = stats.totals;
  const period = "北京时间 " + local(stats.range.from) + " 至 " + local(stats.range.to) + "（不含结束时刻）";
  const summary = [
    creationSummary(t),
    "同期新注册 " +
      t.registrations +
      " 人，其中 " +
      t.registeredCreators +
      " 人开始创建宠物。按账号去重，排除测试和恢复记录。",
    ...(t.activeUsers === undefined ? [] : ["活跃 " + t.activeUsers + " 人，互动 " + t.interactingUsers + " 人。"]),
    "同一设备在开始创建后、统计截止前有拖拽记录就算创建成功。下表共 " +
      details.accounts.length +
      " 个账号、" +
      details.sessions.length +
      " 条创建记录。",
  ].join("\n");
  const title = "运营数据 · " + stats.daily[0].date + (stats.daily.length > 1 ? " 至 " + stats.daily.at(-1).date : "");
  return reportCards(dir, title, period, summary, tables(stats, details));
}

export function reportCards(dir, heading, period, summary, sections, blocks) {
  return (sections.length ? pages(sections) : [[]]).map((page, i, all) => {
    const title = heading + (all.length > 1 ? "（" + (i + 1) + "/" + all.length + "）" : "");
    const text = [period, ...(i ? [] : [summary]), ...page.map((table) => table.join("\n"))].join("\n\n");
    const view = reportView(title, text, undefined, i === 0 ? blocks : undefined);
    // A prepared report can contain private records split over several cards.
    // Only its authorized dashboard (if requested) can represent the complete dataset.
    view.messages[0].createSurface.dataModel.inline = true;
    return { title, text: saveView(dir, view) };
  });
}

export function dailyTable(stats) {
  const fields = [...creationFields, "registrations"];
  if (stats.totals.activeUsers !== undefined) fields.push("activeUsers", "interactingUsers");
  const labels = { ...metrics, registrations: "新注册", activeUsers: "活跃", interactingUsers: "互动" };
  const row = (label, values) => "| " + [label, ...fields.map((k) => values[k])].join(" | ") + " |";
  const header = [row("日期", labels), "| --- |" + " ---: |".repeat(fields.length)];
  const total = row("时段去重", stats.totals);
  const fullYear = stats.daily[0].date.slice(0, 4) !== stats.daily.at(-1).date.slice(0, 4);
  const lines = stats.daily.map((day) => row(fullYear ? day.date : day.date.slice(5), day));
  if (stats.daily.length > 1) lines.push(total);
  return { header, lines, total };
}
