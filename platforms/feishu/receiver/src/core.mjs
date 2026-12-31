import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, existsSync } from "node:fs";
import { dirname } from "node:path";
const hash = (value) => createHash("sha256").update(value).digest("hex");
function text(message, content) {
  if (message.message_type === "text") return String(content.text || "");
  if (message.message_type !== "post") return "";
  const parts = [];
  function walk(node) {
    if (!node || typeof node !== "object") return;
    if (typeof node.title === "string") parts.push(node.title);
    if (typeof node.text === "string") parts.push(node.text);
    for (const v of Object.values(node)) if (typeof v === "object") walk(v);
  }
  walk(content);
  return parts.join("\n");
}
export class Store {
  static inspect(path) {
    if (!existsSync(path)) return { queue: [], uncertain: [] };
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      return {
        queue: db.prepare("SELECT status,COUNT(*) AS count FROM relay_queue GROUP BY status").all(),
        uncertain: db
          .prepare("SELECT id FROM relay_queue WHERE status='uncertain' ORDER BY rowid")
          .all()
          .map((row) => row.id),
      };
    } finally {
      db.close();
    }
  }
  constructor(path) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(path);
    chmodSync(path, 0o600);
    this.db.exec(`PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS relay_queue(id TEXT PRIMARY KEY,payload TEXT,envelope TEXT,status TEXT NOT NULL DEFAULT 'pending');
      UPDATE relay_queue SET status='uncertain' WHERE status='sending';`);
  }
  receive(m) {
    return (
      this.db
        .prepare("INSERT OR IGNORE INTO relay_queue(id,payload) VALUES (?,?)")
        .run(hash(`${m.chat_id}\0${m.message_id}`), JSON.stringify(m)).changes > 0
    );
  }
  uncached() {
    return this.db.prepare("SELECT * FROM relay_queue WHERE status='pending' ORDER BY rowid LIMIT 1").get();
  }
  next() {
    return this.db
      .prepare("SELECT * FROM relay_queue WHERE status IN ('ready','sending','uncertain') ORDER BY rowid LIMIT 1")
      .get();
  }
  cache(id, envelope) {
    this.db
      .prepare("UPDATE relay_queue SET envelope=?,payload=NULL,status='ready' WHERE id=?")
      .run(JSON.stringify(envelope), id);
  }
  status(id, status) {
    this.db.prepare("UPDATE relay_queue SET status=? WHERE id=?").run(status, id);
  }
  complete(id) {
    this.db.prepare("UPDATE relay_queue SET status='done',payload=NULL,envelope=NULL WHERE id=?").run(id);
  }
  confirmDelivered(id) {
    return (
      this.db
        .prepare("UPDATE relay_queue SET status='done',payload=NULL,envelope=NULL WHERE id=? AND status='uncertain'")
        .run(id).changes > 0
    );
  }
  retryUncertain(id) {
    return (
      this.db.prepare("UPDATE relay_queue SET status='ready' WHERE id=? AND status='uncertain'").run(id).changes > 0
    );
  }
  summary() {
    return this.db.prepare("SELECT status,COUNT(*) AS count FROM relay_queue GROUP BY status").all();
  }
  close() {
    this.db.close();
  }
}
export class Relay {
  constructor({ store, allowedChats, directUser, memberTenant, mentionOnly = new Map(), dedicated = [], io }) {
    if (!allowedChats.length) throw new Error("chat_allowlist_required");
    Object.assign(this, { store, allowedChats: new Set(allowedChats), io });
    this.dedicated = new Set(dedicated);
    this.directUser = directUser;
    this.memberTenant = memberTenant;
    this.memberScope = memberTenant && hash(JSON.stringify([memberTenant.appId, memberTenant.key]));
    this.mentionOnly = mentionOnly;
    this.allowedConversations = new Set(allowedChats.map(hash));
    if (directUser) this.allowedConversations.add(hash(directUser));
    this.running = false;
  }
  acceptsGroup(m) {
    if (!this.allowedChats.has(m.chat_id)) return false;
    const bot = this.mentionOnly.get(m.chat_id);
    // Use Feishu event metadata, never a display name or markup from the body.
    return !bot || (Array.isArray(m.mentions) && m.mentions.some((item) => item?.id?.open_id === bot));
  }
  receive(event) {
    const m = event?.message;
    if (
      !m ||
      event.sender?.sender_type !== "user" ||
      typeof m.message_id !== "string" ||
      typeof m.content !== "string" ||
      m.content.length > 100_000
    )
      return false;
    if (m.chat_type === "p2p") {
      const user = event.sender.sender_id?.open_id;
      if (!/^ou_\w+$/.test(user || "") || !/^oc_\w+$/.test(m.chat_id)) return false;
      const tenant = this.memberTenant;
      if (
        tenant &&
        ((event.app_id && event.app_id !== tenant.appId) ||
          (event.tenant_key && event.tenant_key !== tenant.key) ||
          (event.sender.tenant_key && event.sender.tenant_key !== tenant.key))
      )
        return false;
      const owner = user === this.directUser;
      if (!owner && (!tenant || event.sender.tenant_key !== tenant.key)) return false;
      return this.store.receive({ ...m, chat_id: user, memberScope: owner ? undefined : this.memberScope });
    }
    if (m.chat_type !== "group" || !this.acceptsGroup(m)) return false;
    const tenant = this.memberTenant;
    if (
      tenant &&
      ((event.app_id && event.app_id !== tenant.appId) ||
        (event.tenant_key && event.tenant_key !== tenant.key) ||
        (event.sender.tenant_key && event.sender.tenant_key !== tenant.key))
    )
      return false;
    // Keep only a one-way actor key in the transport. Never reuse message-provided identity fields.
    if (this.io.setup?.command(m))
      return this.store.receive({ ...m, deviceSender: event.sender.sender_id?.open_id || null });
    const actor = event.sender.sender_id?.open_id;
    const actorKey =
      tenant && event.sender.tenant_key === tenant.key && /^ou_[\w-]+$/.test(actor || "") ? hash(actor) : undefined;
    if (this.dedicated.has(m.chat_id) && /^ou_[\w-]+$/.test(actor || ""))
      return this.store.receive({ ...m, actorKey, reporterKey: hash(JSON.stringify([hash(m.chat_id), actor])) });
    return this.store.receive({ ...m, actorKey });
  }
  acceptsMember(user, scope) {
    return Boolean(
      this.memberScope && scope === this.memberScope && /^ou_\w+$/.test(user || "") && user !== this.directUser,
    );
  }
  async tick() {
    if (this.running) return { status: "busy" };
    this.running = true;
    try {
      let row = this.io.forward ? this.store.next() : null;
      const pending = row ? null : this.store.uncached();
      if (pending) {
        const m = JSON.parse(pending.payload);
        const member = m.chat_type === "p2p" && this.acceptsMember(m.chat_id, m.memberScope);
        if (
          m.chat_type === "p2p"
            ? !member && (!this.directUser || m.chat_id !== this.directUser || m.memberScope)
            : !this.acceptsGroup(m)
        ) {
          this.store.status(pending.id, "withheld");
          return { status: "withheld" };
        }
        if (this.io.setup?.command(m)) {
          const handled = await this.io.setup.handle(m, m.deviceSender);
          this.store.complete(pending.id);
          return { status: handled || "asset_setup_withheld" };
        }
        let content;
        try {
          content = JSON.parse(m.content);
        } catch {
          content = { unparsed: m.content };
        }
        let attachments = [];
        if (m.message_type !== "text")
          try {
            attachments = await this.io.download(m);
          } catch (error) {
            if (error.name === "AbortError") throw error;
            attachments = [
              {
                status: "unavailable",
                reason: "permission_or_download_failed",
              },
            ];
          }
        this.store.cache(pending.id, {
          schema: "petwins.feishu.message.v1",
          deliveryId: pending.id,
          source: {
            messageId: m.message_id,
            ...(m.actorKey && m.chat_type === "group" ? { actorKey: m.actorKey } : {}),
            ...(this.dedicated.has(m.chat_id) && m.reporterKey
              ? { reporterKey: m.reporterKey, parentId: m.parent_id || null }
              : {}),
            conversationId: hash(m.chat_id),
            ...(member ? { memberUser: m.chat_id, memberScope: m.memberScope } : {}),
            rootId: m.root_id || null,
            threadId: m.thread_id || null,
            createdAt: m.create_time || null,
          },
          message: { type: m.message_type, text: text(m, content), content },
          attachments,
        });
      }
      row ??= this.store.next();
      if (!row) return { status: "idle" };
      const envelope = JSON.parse(row.envelope);
      const { memberUser, memberScope, conversationId } = envelope.source;
      if (
        memberUser
          ? !this.acceptsMember(memberUser, memberScope) || hash(memberUser) !== conversationId
          : !this.allowedConversations.has(conversationId)
      ) {
        this.store.status(row.id, "withheld");
        return { status: "withheld" };
      }
      if (!this.io.forward) return { status: "waiting_target" };
      if (row.status !== "ready") return { status: "needs_reconciliation" };
      this.store.status(row.id, "sending");
      try {
        const receipt = await this.io.forward(envelope);
        if (receipt?.accepted !== true || receipt.deliveryId !== envelope.deliveryId)
          throw new Error("invalid_receipt");
        this.store.complete(row.id);
        return { status: "forwarded" };
      } catch {
        this.store.status(row.id, "uncertain");
        return { status: "needs_reconciliation" };
      }
    } finally {
      this.running = false;
    }
  }
}
