import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";

const local = (value) => new Date(value).toLocaleString("sv-SE", { timeZone: "Asia/Shanghai" });
const cell = (value) =>
  String(value)
    .replaceAll("|", "\\|")
    .replace(/[\r\n]/g, " ");

export function newUserDragReport(snapshot, { petName = "", onlyWithoutDrag = false } = {}) {
  const now = Date.parse(snapshot.at);
  if (!Number.isFinite(now)) throw new Error("invalid_ops_snapshot");
  const date = local(now).slice(0, 10);
  const start = Date.parse(`${date}T00:00:00+08:00`);
  const known = new Map(
    snapshot.users.filter((u) => !u.isTest && Date.parse(u.createdAt) <= now).map((u) => [u.id, u]),
  );
  const users = new Map(
    snapshot.users
      .filter((u) => !u.isTest && Date.parse(u.createdAt) >= start && Date.parse(u.createdAt) <= now)
      .map((u) => [u.id, u]),
  );
  const sessions = new Map();
  for (const s of snapshot.sessions) {
    if (!known.has(s.userId) || !Number.isFinite(Date.parse(s.createdAt)) || Date.parse(s.createdAt) > now) continue;
    const key = JSON.stringify([s.userId, s.deviceId, s.localPetId || s.sessionId]);
    if (!sessions.has(key) || Date.parse(sessions.get(key).createdAt) > Date.parse(s.createdAt)) sessions.set(key, s);
  }
  const identities = new Map(snapshot.identities.map((i) => [i.deviceId, i]));
  const successful = new Set();
  const rows = [];
  const rowUsers = new Map();
  for (const [id] of petName ? known : users) {
    const mine = [...sessions.values()].filter((s) => s.userId === id);
    const devices = (snapshot.devices || []).filter((d) => d.userId === id).map((d) => ({ ...d, createdAt: null }));
    for (const s of mine.length ? mine : devices.length ? devices : [{ createdAt: null }]) {
      const drags = new Map(
        snapshot.drags
          .filter(
            (e) =>
              s.deviceId &&
              e.deviceId === s.deviceId &&
              Date.parse(e.receivedAt) > Date.parse(s.createdAt) &&
              Date.parse(e.receivedAt) >= start &&
              Date.parse(e.receivedAt) <= now,
          )
          .map((e) => [e.id, e]),
      );
      if (drags.size && users.has(id)) successful.add(id);
      const identity = identities.get(s.deviceId) || {};
      const os = identity.osVersion || "未上报";
      const row = {
        user: `用户${createHash("sha256").update(id).digest("hex").slice(0, 8)}`,
        newUser: users.has(id),
        pet: s.createdAt ? s.petName || "未命名" : "未创建",
        os:
          os === "未上报"
            ? os
            : /^(macos|darwin)$/i.test(identity.platform || "") && !/mac/i.test(os)
              ? `macOS ${os}`
              : /^windows$/i.test(identity.platform || "") && !/windows/i.test(os)
                ? `Windows ${os}`
                : os,
        app: identity.appVersion || "未上报",
        createdAt: s.createdAt,
        dragCount: drags.size,
        lastDragAt:
          [...drags.values()].map((e) => e.receivedAt).sort((a, b) => Date.parse(b) - Date.parse(a))[0] || null,
      };
      rows.push(row);
      rowUsers.set(row, id);
    }
  }
  const summary = { newUsers: users.size, withDrag: successful.size, withoutDrag: users.size - successful.size };
  const selected = rows.filter(
    (r) =>
      (!petName || r.pet.toLocaleLowerCase().includes(petName.toLocaleLowerCase())) &&
      (!onlyWithoutDrag || !successful.has(rowUsers.get(r))),
  );
  const text = [
    `${date} 截至北京时间 ${local(now).slice(11, 16)}，新增 ${summary.newUsers} 人；已有拖拽 ${summary.withDrag} 人，尚无拖拽 ${summary.withoutDrag} 人。`,
    "口径：北京时间今天有宠物创建记录的用户，排除标记测试用户，按用户去重；成功仅看对应设备在创建后的拖拽。",
    "",
    "| 宠物 | 系统版本 | APP | 是否成功拖拽 |",
    "| --- | --- | --- | --- |",
    ...selected.map(
      (r) => `| ${cell(r.pet)} | ${cell(r.os)} | ${cell(r.app)} | ${r.dragCount ? `有（${r.dragCount} 次）` : "无"} |`,
    ),
    ...(selected.length ? [] : ["未找到匹配记录。"]),
    ...selected
      .filter((r) => !r.dragCount || petName)
      .map(
        (r) =>
          `${cell(r.pet)}（${r.user}${r.newUser ? "" : "，非今日创建用户"}）：创建 ${r.createdAt ? local(r.createdAt) : "尚无记录"}；最后拖拽 ${r.lastDragAt ? local(r.lastDragAt) : "无"}。`,
      ),
  ].join("\n");
  return { date, asOf: snapshot.at, timezone: "Asia/Shanghai", summary, rows: selected, text };
}

export async function queryNewUserDrag(config, args = {}, signal) {
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,100}$/.test(config?.sshHost || "")) throw new Error("invalid_ops_host");
  if (args.petName !== undefined && (typeof args.petName !== "string" || args.petName.length > 120))
    throw new Error("invalid_pet_name");
  const source = readFileSync(new URL("./new-user-drag-reader.py", import.meta.url));
  const raw = await new Promise((resolve, reject) => {
    const child = spawn(
      "/usr/bin/ssh",
      [
        "-T",
        "-S",
        "none",
        "-o",
        "ControlMaster=no",
        "-o",
        "BatchMode=yes",
        "-o",
        "StrictHostKeyChecking=yes",
        "-o",
        "ConnectTimeout=10",
        config.sshHost,
        "python3 -B -",
      ],
      {
        stdio: ["pipe", "pipe", "pipe"],
        signal: AbortSignal.any([AbortSignal.timeout(45_000), ...(signal ? [signal] : [])]),
      },
    );
    const chunks = [];
    let size = 0;
    child.stdout.on("data", (chunk) => {
      size += chunk.length;
      if (size > 4 * 1024 * 1024) child.kill();
      else chunks.push(chunk);
    });
    child.stderr.resume();
    child.once("error", () => reject(new Error("ops_query_unavailable")));
    child.once("close", (code) =>
      code === 0 && size <= 4 * 1024 * 1024
        ? resolve(Buffer.concat(chunks))
        : reject(new Error("ops_query_unavailable")),
    );
    child.stdin.on("error", () => {});
    child.stdin.end(source);
  });
  return newUserDragReport(JSON.parse(raw), args);
}
