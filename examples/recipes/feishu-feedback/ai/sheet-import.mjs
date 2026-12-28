import { isDeepStrictEqual } from "node:util";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

const digest = (s) => createHash("sha256").update(s).digest("hex");
function checked(result) {
  if (
    !/^[A-Za-z0-9]{10,128}$/.test(result?.token) ||
    !/^https:\/\/(?:[a-z0-9-]+\.)*(?:feishu\.cn|larksuite\.com)\/sheets\/[A-Za-z0-9]{10,128}$/.test(result.url) ||
    !result.url.endsWith("/" + result.token)
  )
    throw Error("invalid_sheet_result");
  return { token: result.token, url: result.url };
}

export class SheetImports {
  constructor(history, drive) {
    this.history = history;
    this.drive = drive;
    this.db = history.inbox.db;
    this.db.exec("CREATE TABLE IF NOT EXISTS sheet_imports(source TEXT PRIMARY KEY,ticket TEXT,result TEXT)");
  }
  async convert({ deliveryId, ref }) {
    const { history, drive, db } = this;
    const file = history.refs.get(ref);
    if (!file || file.deliveryId !== deliveryId || file.kind !== "file") throw Error("history_search_required");
    if (!/^.+\.(?:xlsx|xls|csv)$/i.test(file.name)) throw Error("sheet_format_unsupported");
    const request = async () => {
      const m = await history.anchor(deliveryId);
      if (!isDeepStrictEqual(JSON.parse(m.body.content), history.inbox.get(deliveryId).envelope.message.content))
        throw Error("sheet_request_changed");
      return m;
    };
    const verifySource = async () => {
      const [m, attachment] = await Promise.all([request(), history.client.get(file.message_id)]);
      if (
        !["text", "post"].includes(m.msg_type) ||
        !attachment ||
        attachment.deleted ||
        attachment.message_id !== file.message_id ||
        attachment.msg_type !== "file" ||
        attachment.chat_id !== m.chat_id ||
        attachment.sender?.sender_type !== "user" ||
        attachment.sender.id !== m.sender.id ||
        JSON.parse(attachment.body.content).file_key !== file.key
      )
        throw Error("invalid_sheet_source");
      return m;
    };
    const m = await verifySource();
    const conversation = history.inbox.get(deliveryId).envelope.source.conversationId;
    const privateChat = conversation === digest(m.sender.id);
    const target = privateChat ? ["openid", m.sender.id] : ["openchat", m.chat_id];
    const source = digest(JSON.stringify([conversation, m.sender.id, file.message_id, file.key]));
    const title = file.name.replace(/\.[^.]+$/, "").trim();
    if (!title) throw Error("invalid_sheet_name");
    let job = db.prepare("SELECT * FROM sheet_imports WHERE source=?").get(source);
    if (!job) {
      const bytes = await history.client.download(file);
      if (!bytes.length || bytes.length > 20 * 1024 * 1024) throw Error("sheet_import_size_limit");
      const upload = await drive.upload(file.name, bytes);
      await request();
      if (!db.prepare("INSERT OR IGNORE INTO sheet_imports(source) VALUES(?)").run(source).changes)
        throw Error("sheet_import_pending");
      try {
        const ticket = await drive.create(upload, title, file.name.split(".").at(-1).toLowerCase());
        if (!ticket) throw Error("sheet_import_unconfirmed");
        db.prepare("UPDATE sheet_imports SET ticket=? WHERE source=?").run(ticket, source);
        job = { ticket };
      } catch (e) {
        // A lost response can conceal a successful write. Only a definite rejection permits a new task.
        if (e.rejected) db.prepare("DELETE FROM sheet_imports WHERE source=? AND ticket IS NULL").run(source);
        throw e;
      }
    }
    if (!job.ticket) throw Error("sheet_import_unconfirmed");
    let result;
    try {
      result = checked(job.result ? JSON.parse(job.result) : await drive.result(job.ticket));
    } catch (e) {
      if (e.message === "sheet_import_failed")
        db.prepare("DELETE FROM sheet_imports WHERE source=? AND ticket=? AND result IS NULL").run(source, job.ticket);
      throw e;
    }
    if (!job.result) db.prepare("UPDATE sheet_imports SET result=? WHERE source=?").run(JSON.stringify(result), source);
    const { token, url } = result;
    const tabs = await drive.sheets(token);
    if (!Array.isArray(tabs) || !tabs.length) throw Error("sheet_verification_failed");
    if (!(await drive.canEdit(token, ...target))) {
      const current = await verifySource();
      if (current.sender.id !== m.sender.id || current.chat_id !== m.chat_id) throw Error("invalid_sheet_source");
      await drive.grant(token, ...target);
      if (!(await drive.canEdit(token, ...target))) throw Error("sheet_access_unconfirmed");
    }
    return { title, url, count: tabs.length, privateChat };
  }
}

export function sheetView({ title, url, count, privateChat }) {
  return {
    title: "已转为飞书在线表格",
    messages: [
      {
        version: "1.0",
        createSurface: {
          surfaceId: "sheet",
          catalogId: "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json",
          components: [
            { id: "root", component: "Column", children: ["name", "summary", "open"] },
            { id: "name", component: "Text", text: title },
            {
              id: "summary",
              component: "Text",
              variant: "caption",
              text: count + " 张工作表 · " + (privateChat ? "你可以编辑" : "本群成员可编辑"),
            },
            {
              id: "open",
              component: "Button",
              variant: "primary",
              child: "label",
              action: { functionCall: { "@call": "openUrl", args: { url } } },
            },
            { id: "label", component: "Text", text: "打开在线表格" },
          ],
          dataModel: {},
        },
      },
    ],
  };
}

// The CLI's +import shortcut also grants its logged-in user management rights.
// Keep import and collaboration separate so only the authenticated chat gets access.
export function sheetDrive({ program, profile }) {
  const cli = (stage, args, input) =>
    new Promise((resolve, reject) => {
      const child = execFile(
        program,
        [...args, "--profile", profile, "--as", "bot", "--json"],
        { timeout: 120000, maxBuffer: 4 * 1024 * 1024 },
        (error, stdout, stderr) => {
          let response;
          for (const text of [stdout, stderr]) {
            try {
              response = JSON.parse(text);
              break;
            } catch {}
          }
          if (!error && response?.ok === true && response.identity === "bot" && response.data)
            return resolve(response.data);
          const failure = response?.error;
          const denied = failure?.subtype === "app_scope_not_applied";
          reject(
            Object.assign(Error(denied ? "sheet_permission_required" : "sheet_" + stage + "_failed"), {
              rejected: denied || failure?.type === "validation",
              code: failure?.code,
              requiredScopes: denied ? failure.missing_scopes : undefined,
            }),
          );
        },
      );
      child.stdin.on("error", () => {});
      child.stdin.end(input);
    });
  const api = (stage, method, path, body, bytes) =>
    cli(
      stage,
      [
        "api",
        method,
        "/open-apis/" + path,
        ...(body ? ["--data", JSON.stringify(body)] : []),
        ...(bytes ? ["--file", "file=-"] : []),
      ],
      bytes,
    );
  return {
    async upload(name, bytes) {
      const r = await api(
        "upload",
        "POST",
        "drive/v1/medias/upload_all",
        {
          file_name: name,
          parent_type: "ccm_import_open",
          size: String(bytes.length),
          extra: JSON.stringify({ file_extension: name.split(".").at(-1).toLowerCase(), obj_type: "sheet" }),
        },
        bytes,
      );
      if (!r.file_token) throw Error("sheet_upload_failed");
      return r.file_token;
    },
    async create(file_token, file_name, file_extension) {
      const r = await api("create", "POST", "drive/v1/import_tasks", {
        file_token,
        file_name,
        file_extension,
        type: "sheet",
        point: { mount_key: "", mount_type: 1 },
      });
      return r.ticket;
    },
    async result(ticket) {
      for (let n = 0; n < 30; n++) {
        const { result } = await api("poll", "GET", "drive/v1/import_tasks/" + encodeURIComponent(ticket));
        if (result?.job_status === 0) return result;
        if (!Number.isInteger(result?.job_status)) throw Error("sheet_poll_failed");
        if (![1, 2].includes(result.job_status)) throw Error("sheet_import_failed");
        await delay(2000);
      }
      throw Error("sheet_import_pending");
    },
    async sheets(token) {
      return (await api("verify", "GET", "sheets/v3/spreadsheets/" + token + "/sheets/query")).sheets;
    },
    async canEdit(token, type, who) {
      const r = await cli("access", [
        "api",
        "GET",
        "/open-apis/drive/v1/permissions/" + token + "/members",
        "--params",
        JSON.stringify({ type: "sheet" }),
      ]);
      if (!Array.isArray(r.items)) throw Error("sheet_access_unconfirmed");
      return r.items.some(
        (m) => m.member_type === type && m.member_id === who && ["edit", "full_access"].includes(m.perm),
      );
    },
    grant: (token, type, who) =>
      cli("grant", [
        "drive",
        "+member-add",
        "--type",
        "sheet",
        "--token",
        token,
        "--member-type",
        type,
        "--member-id",
        who,
        "--perm",
        "edit",
        "--yes",
      ]),
  };
}
