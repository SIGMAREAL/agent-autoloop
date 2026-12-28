import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { endpoint } from "../../maozai-assets/cli.mjs";

const hash = (s) => createHash("sha256").update(s).digest("hex");
const groupActor = (chat, user) => hash(chat + "\0" + user);
const guide =
  "把下面这句话复制给你电脑上的 AI\n\n请读取 " +
  new URL("/SKILL.md", endpoint) +
  " ，帮当前 AI 安装猫在素材库 Skill，完成设备绑定后查一次 Logo 验证。\n\n首次安装后，把自己电脑生成的「绑定素材库 …」整行发回本群。请在 15 分钟内完成。不要发送密钥或替别人确认。";
const help =
  /^(?:请|麻烦)?(?:帮我|给我|我想|我要|如何|怎么|可以|能否|能不能)?(?:给我|帮我)?(?:的)?(?:codex|claude|cursor|ai)?(?:安装|配置|开通|接入|连接|绑定|使用)?(?:一下|下)?(?:猫在|团队|猫在团队)?素材库(?:的)?(?:skill|技能|cli)?(?:怎么(?:绑定|配置|安装|连接|用|接入)|可以吗|吗)?[？?。！!]?$/i;
export class AssetSetup {
  constructor({ db, chat, members, publish, reply }) {
    Object.assign(this, { db, chat, members, publish, reply });
    db.exec("CREATE TABLE IF NOT EXISTS asset_devices(device TEXT PRIMARY KEY, member TEXT NOT NULL)");
    // Previously bound devices already received a confirmation. Keep failed replies retryable across restarts.
    if (
      !db
        .prepare("PRAGMA table_info(asset_devices)")
        .all()
        .some((column) => column.name === "confirmed")
    )
      db.exec("ALTER TABLE asset_devices ADD COLUMN confirmed INTEGER NOT NULL DEFAULT 1");
    this.pending = Promise.resolve();
  }
  command(m) {
    if (m.chat_type !== "group" || m.chat_id !== this.chat || !["text", "post"].includes(m.message_type)) return null;
    let text;
    try {
      const body = JSON.parse(m.content);
      if (m.message_type === "post") {
        const [line] = body.content;
        if (body.title || body.content.length !== 1 || !line.every((part) => part.tag === "text")) return null;
        text = line.map((part) => part.text).join("");
      } else text = body.text;
      text = text.trim().replace(/^@_user_\d+\s+/, "");
    } catch {
      return null;
    }
    const match = /^绑定素材库\s+(\d{10}\.[\w-]{43})$/.exec(text);
    if (match) return { device: match[1] };
    if (help.test(text.replace(/\s/g, "")) && /安装|配置|开通|接入|连接|绑定|使用|怎么|skill|技能|cli/i.test(text))
      return { guide: true };
    return null;
  }
  refresh(grant, confirm) {
    // Serialize snapshot updates with member changes. Never publish a partial group roster.
    const run = this.pending.then(async () => {
      const previous = this.db.prepare("SELECT device,member,confirmed FROM asset_devices").all();
      if (!grant && !previous.length) return;
      const members = await this.members();
      const current = new Set([...members].map((id) => groupActor(this.chat, id)));
      const next = previous.filter((row) => current.has(row.member));
      if (grant) {
        if (!current.has(grant.member)) return false;
        const found = previous.find((row) => row.device === grant.device);
        if (found && found.member !== grant.member) return false;
        if (found) return found.confirmed ? "asset_setup_duplicate" : confirm();
        next.push({ ...grant, confirmed: 0 });
      }
      await this.publish(next.map((row) => row.device));
      this.db.exec("BEGIN IMMEDIATE");
      try {
        this.db.exec("DELETE FROM asset_devices");
        const save = this.db.prepare("INSERT INTO asset_devices(device,member,confirmed) VALUES(?,?,?)");
        for (const row of next) save.run(row.device, row.member, row.confirmed);
        this.db.exec("COMMIT");
      } catch (error) {
        this.db.exec("ROLLBACK");
        throw error;
      }
      return grant ? confirm() : true;
    });
    this.pending = run.catch(() => {});
    return run;
  }
  async handle(m, user) {
    const cmd = this.command(m);
    if (!cmd || !/^ou_[\w]+$/.test(user || "")) return false;
    const tell = async (title, text, key) => {
      try {
        await this.reply(m.message_id, title, text, key);
        return "asset_setup_answered";
      } catch {
        // A failed card must not put a completed credential grant back on the queue.
        return "asset_setup_reply_failed";
      }
    };
    if (cmd.guide) return tell("配置猫在素材库", guide);
    const age = Date.now() / 1000 - Number(cmd.device.split(".")[0]);
    if (age < -60 || age > 900)
      return tell("确认信息已过期", "请检查本机时间，让你的 AI 重新运行 setup，再发送新生成的确认信息。");
    const grant = { member: groupActor(this.chat, user), device: cmd.device };
    try {
      const result = await this.refresh(grant, async () => {
        const state = await tell(
          "素材库已绑定",
          "这台设备可以查询、下载和新增素材。回到刚才的 AI 说「帮我查一下 Logo」即可验证。",
          grant.member + ":" + grant.device,
        );
        if (state === "asset_setup_answered")
          this.db
            .prepare("UPDATE asset_devices SET confirmed=1 WHERE device=? AND member=?")
            .run(grant.device, grant.member);
        return state;
      });
      return result || tell("未通过绑定核验", "请在专用群用本人的飞书身份发送自己电脑生成的确认信息。");
    } catch {
      return tell("暂时无法确认绑定", "请稍后重新发送本机的绑定信息重试。");
    }
  }
}
export async function groupMembers(client, chat) {
  const members = new Set();
  let token;
  do {
    const r = await client.im.chatMembers.get({
      path: { chat_id: chat },
      params: { member_id_type: "open_id", page_size: 100, page_token: token },
    });
    if (r.code || !Array.isArray(r.data?.items) || r.data.trigger_security_conf_limit)
      throw Error("member_list_unavailable");
    for (const item of r.data.items) {
      if (!/^ou_[\w]+$/.test(item.member_id || "")) throw Error("invalid_member");
      members.add(item.member_id);
    }
    if (!r.data.has_more) break;
    if (!r.data.page_token || token === r.data.page_token) throw Error("member_list_incomplete");
    token = r.data.page_token;
  } while (token);
  return members;
}
export function publisher(keyFile, signal) {
  if (statSync(keyFile).mode & 0o077) throw Error("private_binder_required");
  const key = readFileSync(keyFile, "utf8").trim();
  if (!/^mb_[\w-]{43}$/.test(key)) throw Error("invalid_binder");
  return async (devices) => {
    const res = await fetch(new URL("devices", endpoint), {
      method: "PUT",
      headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
      body: JSON.stringify({ devices }),
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    });
    if (!res.ok || (await res.json()).active !== devices.length) throw Error("device_sync_failed");
  };
}
export async function setupReply(client, id, title, text, key = id) {
  const { renderReply } = await import("../../../../plugins/feishu-replies/channel.ts");
  const card = await renderReply({ rule: "asset-setup", kind: "notice", state: "closed", title, text }, "asset-setup");
  const res = await client.im.message.reply({
    path: { message_id: id },
    data: { uuid: hash("skill:" + key).slice(0, 40), msg_type: "interactive", content: JSON.stringify(card) },
  });
  if (res.code || !res.data?.message_id) throw Error("setup_reply_failed");
}
