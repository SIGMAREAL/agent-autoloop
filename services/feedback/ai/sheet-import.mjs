import { resourceView } from "@agent-autoloop/a2ui";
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
    const { source, privateChat, target, request, checked, verify } = await history.attachments.sheetSource(
      deliveryId,
      file,
    );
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
      await verify();
      await drive.grant(token, ...target);
      if (!(await drive.canEdit(token, ...target))) throw Error("sheet_access_unconfirmed");
    }
    return { title, url, count: tabs.length, privateChat };
  }
}

export function sheetView({ title, url, count, privateChat }) {
  return resourceView(
    "sheet",
    "已转为飞书在线表格",
    [
      { label: title },
      { label: count + " 张工作表 · " + (privateChat ? "你可以编辑" : "本群成员可编辑"), caption: true },
    ],
    { label: "打开在线表格", url },
  );
}

// The CLI's +import shortcut also grants its logged-in user management rights.
// Keep import and collaboration separate so only the authenticated chat gets access.
