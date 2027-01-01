import { capture } from "../../../platforms/core/review-feed.mjs";
import { check, snapshot } from "./authorization.mjs";
import { source } from "../../../platforms/core/policy.mjs";
import { statusRequest } from "./bug-question.mjs";
import { DatabaseSync } from "node:sqlite";
import { createHash, timingSafeEqual } from "node:crypto";
import { mkdirSync, chmodSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { join, isAbsolute } from "node:path";
import { createServer } from "node:http";
import { MAX_MEDIA_BYTES } from "../../../platforms/core/limits.mjs";

export const isId = (value) => /^[a-f0-9]{64}$/.test(value || "");
const digest = (value) => createHash("sha256").update(value).digest("hex");
const MAX_RESOURCE = MAX_MEDIA_BYTES;
const MAX_BODY = 72 * 1024 * 1024;

export class Inbox {
  constructor(dir, allowedConversations, eventType, remote = false) {
    const p = source(eventType);
    this.eventType = p.eventType;
    this.schema = remote ? "petwins.mcp.request.v1" : p.schema;
    this.platform = p;
    if (!isAbsolute(dir) || !allowedConversations.length || !allowedConversations.every(isId))
      throw new Error("invalid_ai_config");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
    this.dir = dir;
    this.allowed = new Set(allowedConversations);
    this.db = new DatabaseSync(join(dir, "feedback.sqlite"));
    chmodSync(join(dir, "feedback.sqlite"), 0o600);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS feedback(
        id TEXT PRIMARY KEY, digest TEXT NOT NULL, envelope TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'pending', hub_event INTEGER,
        searched INTEGER NOT NULL DEFAULT 0, decision TEXT, reason TEXT,
        issue INTEGER, creation_state TEXT);
      CREATE TABLE IF NOT EXISTS resources(feedback_id TEXT NOT NULL, position INTEGER NOT NULL,
        bytes BLOB NOT NULL, PRIMARY KEY(feedback_id,position));
      CREATE TABLE IF NOT EXISTS recovered_resources(feedback_id TEXT NOT NULL,position INTEGER NOT NULL,
        metadata TEXT NOT NULL,PRIMARY KEY(feedback_id,position));
      CREATE TABLE IF NOT EXISTS media_recovery_decisions(feedback_id TEXT NOT NULL,decision TEXT NOT NULL,
        reason TEXT NOT NULL,recovered_from TEXT NOT NULL,at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS issue_routes(delivery TEXT,action TEXT,area TEXT,repo TEXT,PRIMARY KEY(delivery,action));
      CREATE TABLE IF NOT EXISTS issue_cards(feedback_id TEXT PRIMARY KEY,issue INTEGER NOT NULL,
        state TEXT NOT NULL DEFAULT 'pending',payload TEXT,message_id TEXT);
      CREATE TABLE IF NOT EXISTS feedback_plans(feedback_id TEXT PRIMARY KEY,plan TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS feedback_actions(feedback_id TEXT NOT NULL,action_key TEXT NOT NULL,
        description TEXT NOT NULL,searched INTEGER NOT NULL DEFAULT 0,decision TEXT,reason TEXT,
        issue INTEGER,creation_state TEXT,PRIMARY KEY(feedback_id,action_key));
      CREATE TABLE IF NOT EXISTS action_issue_cards(feedback_id TEXT NOT NULL,action_key TEXT NOT NULL,
        issue INTEGER NOT NULL,state TEXT NOT NULL DEFAULT 'pending',payload TEXT,message_id TEXT,
        PRIMARY KEY(feedback_id,action_key));
      CREATE TABLE IF NOT EXISTS issue_write_attempts(
        id INTEGER PRIMARY KEY,feedback_id TEXT NOT NULL,action_key TEXT NOT NULL,
        started_at TEXT NOT NULL,finished_at TEXT,state TEXT NOT NULL,draft TEXT,error TEXT,issue INTEGER);
      CREATE INDEX IF NOT EXISTS issue_write_attempt_scope ON issue_write_attempts(feedback_id,action_key,id);
      CREATE TABLE IF NOT EXISTS issue_write_recoveries(
        feedback_id TEXT NOT NULL,action_key TEXT NOT NULL,at TEXT NOT NULL,reason TEXT NOT NULL,checked INTEGER NOT NULL);`);
    // Validate existing state before any recovery, including databases created before this check.
    try {
      const routes = this.db.prepare(
        "SELECT DISTINCT json_extract(envelope,'$.schema') AS schema, json_extract(envelope,'$.source.conversationId') AS conversation FROM feedback",
      );
      for (const route of routes.iterate()) this.assertRoute(route.schema, route.conversation);
    } catch (error) {
      this.db.close();
      throw error;
    }
  }
  assertRoute(schema, conversation) {
    if (schema !== this.schema) throw Error("feedback_state_route_mismatch");
    if (!this.allowed.has(conversation)) throw Error("unauthorized_conversation");
  }
  get(id) {
    if (!isId(id)) throw new Error("invalid_feedback_id");
    const r = this.db.prepare("SELECT * FROM feedback WHERE id=?").get(id);
    if (!r) throw new Error("unknown_feedback");
    const actionPlan = this.db
      .prepare("SELECT * FROM feedback_actions WHERE feedback_id=? ORDER BY rowid")
      .all(id)
      .map((a) => ({
        actionKey: a.action_key,
        description: a.description,
        searched: Boolean(a.searched),
        decision: a.decision,
        reason: a.reason,
        issueNumber: a.issue,
        creationState: a.creation_state,
        ...(a.decision ? {} : { writeFailure: this.writeFailure(id, a.action_key) }),
      }));
    const envelope = JSON.parse(r.envelope);
    this.assertRoute(envelope.schema, envelope.source?.conversationId);
    for (const recovery of this.db
      .prepare("SELECT position,metadata FROM recovered_resources WHERE feedback_id=?")
      .all(id))
      envelope.attachments[recovery.position] = JSON.parse(recovery.metadata);
    return {
      deliveryId: r.id,
      envelope,
      state: r.state,
      hubEvent: r.hub_event,
      searched: Boolean(r.searched),
      decision: r.decision,
      reason: r.reason,
      issueNumber: r.issue,
      creationState: r.creation_state,
      ...(r.decision ? {} : { writeFailure: this.writeFailure(id) }),
      actionPlan,
      issueNumbers: actionPlan.length
        ? [...new Set(actionPlan.map((a) => a.issueNumber).filter((n) => n !== null))]
        : r.issue
          ? [r.issue]
          : [],
    };
  }
  scope(id, actionKey = null) {
    const parent = this.get(id);
    if (actionKey === null) {
      if (parent.actionPlan.length) throw new Error("action_key_required");
      return { row: parent, table: "feedback", where: "id=?", params: [id] };
    }
    if (typeof actionKey !== "string" || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(actionKey))
      throw new Error("invalid_action_key");
    const row = parent.actionPlan.find((a) => a.actionKey === actionKey);
    if (!row) throw new Error("unknown_action");
    return {
      row: { deliveryId: id, ...row },
      table: "feedback_actions",
      where: "feedback_id=? AND action_key=?",
      params: [id, actionKey],
    };
  }
  planActions(id, actions) {
    if (
      !Array.isArray(actions) ||
      !actions.length ||
      actions.length > 50 ||
      actions.some(
        (a) =>
          !a ||
          typeof a.key !== "string" ||
          !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(a.key) ||
          typeof a.description !== "string" ||
          !a.description.trim() ||
          a.description.length > 2000,
      ) ||
      new Set(actions.map((a) => a.key)).size !== actions.length
    )
      throw new Error("invalid_action_plan");
    const plan = JSON.stringify(actions.map(({ key, description }) => ({ key, description })));
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const row = this.get(id),
        old = this.db.prepare("SELECT plan FROM feedback_plans WHERE feedback_id=?").get(id);
      if (old) {
        if (old.plan !== plan) throw new Error("action_plan_conflict");
      } else {
        if (row.decision || row.creationState) throw new Error("feedback_already_decided");
        this.db.prepare("INSERT INTO feedback_plans(feedback_id,plan) VALUES (?,?)").run(id, plan);
        for (const a of actions)
          this.db
            .prepare("INSERT INTO feedback_actions(feedback_id,action_key,description) VALUES (?,?,?)")
            .run(id, a.key, a.description);
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return this.get(id);
  }
  finishPlan(id) {
    const actions = this.get(id).actionPlan;
    if (!actions.length || actions.some((a) => !a.decision)) return;
    const decision = ["created", "duplicate", "needs_info", "ignored"].find((d) =>
      actions.some((a) => a.decision === d),
    );
    const issue =
      actions.find((a) => a.decision === "created")?.issueNumber ??
      actions.find((a) => a.issueNumber)?.issueNumber ??
      null;
    this.db
      .prepare("UPDATE feedback SET decision=?,reason=?,issue=?,creation_state=? WHERE id=? AND decision IS NULL")
      .run(
        decision,
        `AI 已完成 ${actions.length} 个任务的逐项判断`,
        issue,
        decision === "created" ? "created" : null,
        id,
      );
  }
  accept(e) {
    if (
      e?.schema !== this.schema ||
      !isId(e.deliveryId) ||
      typeof e.message?.type !== "string" ||
      typeof e.message?.text !== "string" ||
      e.message.text.length > 100_000 ||
      JSON.stringify(e.message.content ?? {}).length > 200_000 ||
      !Array.isArray(e.attachments) ||
      e.attachments.length > 10
    )
      throw new Error("invalid_envelope");
    if (!this.allowed.has(e.source?.conversationId)) throw new Error("unauthorized_conversation");
    const hash = digest(JSON.stringify(e));
    const old = this.db.prepare("SELECT digest FROM feedback WHERE id=?").get(e.deliveryId);
    if (old) {
      if (old.digest !== hash) throw new Error("delivery_conflict");
      return { accepted: true, deliveryId: e.deliveryId };
    }
    const resources = e.attachments.map((a) => {
      if (a.status === "unavailable")
        return {
          status: "unavailable",
          reason: String(a.reason || "unavailable").slice(0, 200),
        };
      if (
        a.status !== "available" ||
        typeof a.base64 !== "string" ||
        a.base64.length > Math.ceil(MAX_RESOURCE / 3) * 4 ||
        a.base64.length % 4 !== 0
      )
        throw new Error("invalid_attachment");
      const bytes = Buffer.from(a.base64, "base64");
      if (bytes.length > MAX_RESOURCE || bytes.toString("base64") !== a.base64) throw new Error("invalid_attachment");
      return {
        status: "available",
        name: String(a.name || "attachment").slice(0, 255),
        mimeType: String(a.mimeType || "application/octet-stream").slice(0, 100),
        bytes,
      };
    });
    if (resources.reduce((sum, a) => sum + (a.bytes?.length || 0), 0) > MAX_MEDIA_BYTES)
      throw new Error("invalid_attachment");
    const folder = join(this.dir, "resources", e.deliveryId);
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const attachments = resources.map((a, index) => {
      if (!a.bytes) return a;
      const { bytes, ...metadata } = a,
        path = join(folder, String(index));
      writeFileSync(path, bytes, { mode: 0o600 });
      return { ...metadata, path, size: bytes.length, sha256: digest(bytes) };
    });
    const envelope = {
      schema: e.schema,
      deliveryId: e.deliveryId,
      source: {
        ...(this.platform.capabilities.includes("actor")
          ? { platform: this.platform.id, actorId: String(e.source.actorId || "").slice(0, 100) }
          : {}),
        ...(isId(e.source.actorKey) && !this.platform.capabilities.includes("actor")
          ? { actorKey: e.source.actorKey }
          : {}),
        messageId: String(e.source.messageId || "").slice(0, 500),
        conversationId: e.source.conversationId,
        ...(this.platform.capabilities.includes("forms") && isId(e.source.reporterKey)
          ? { reporterKey: e.source.reporterKey, parentId: String(e.source.parentId || "").slice(0, 500) }
          : {}),
        rootId: String(e.source.rootId || "").slice(0, 500),
        threadId: String(e.source.threadId || "").slice(0, 500),
        createdAt: String(e.source.createdAt || "").slice(0, 100),
      },
      message: e.message,
      attachments,
    };
    // The receipt covers both metadata and bytes. Materialized files are only a recoverable cache.
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db
        .prepare("INSERT INTO feedback(id,digest,envelope) VALUES (?,?,?)")
        .run(e.deliveryId, hash, JSON.stringify(envelope));
      resources.forEach((a, index) => {
        if (a.bytes)
          this.db
            .prepare("INSERT INTO resources(feedback_id,position,bytes) VALUES (?,?,?)")
            .run(e.deliveryId, index, a.bytes);
      });
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return { accepted: true, deliveryId: e.deliveryId };
  }
  relatedReports({ source, deliveryId }) {
    const at = Number(source.createdAt);
    if (!isId(source.reporterKey) || !Number.isSafeInteger(at) || at <= 0) return [];
    // A nearby message is only a lead. Only a direct reply can reference an older report.
    const rows = this.db.prepare(`WITH items AS (
      SELECT id, issue, envelope, json_extract(envelope,'$.source.messageId') AS mid,
      CAST(json_extract(envelope,'$.source.createdAt') AS INTEGER) AS ts
      FROM feedback WHERE id<>? AND json_extract(envelope,'$.source.conversationId')=?
        AND json_extract(envelope,'$.source.reporterKey')=?
    ) SELECT id,issue,envelope,mid=? AS direct FROM items
      WHERE ts>0 AND ts<=? AND (mid=? OR ts>=?) ORDER BY direct DESC,ts DESC LIMIT 4`);
    const parent = source.parentId || source.rootId || null;
    return rows
      .all(deliveryId, source.conversationId, source.reporterKey, parent, at, parent, at - 600000)
      .flatMap(({ id, issue, envelope, direct }) => {
        const e = JSON.parse(envelope);
        if (statusRequest(e)) return [];
        return [
          {
            deliveryId: id,
            relation: direct ? "reply" : "recent",
            createdAt: e.source.createdAt,
            issue,
            media: e.attachments.map((a) => a.mimeType || a.status),
          },
        ];
      });
  }
  readAttachment(id, index) {
    const a = this.get(id).envelope.attachments[index];
    const r = this.db.prepare("SELECT bytes FROM resources WHERE feedback_id=? AND position=?").get(id, index);
    if (a?.status !== "available" || !r) throw new Error("attachment_unavailable");
    const bytes = Buffer.from(r.bytes);
    if (digest(bytes) !== a.sha256) throw new Error("attachment_corrupt");
    if (!existsSync(a.path) || digest(readFileSync(a.path)) !== a.sha256) {
      mkdirSync(join(this.dir, "resources", id), {
        recursive: true,
        mode: 0o700,
      });
      writeFileSync(a.path, bytes, { mode: 0o600 });
    }
    return bytes;
  }
  // Operator-only recovery: retain the original intake digest, envelope and decisions.
  // This method is deliberately absent from the model's MCP tool set.
  recoverAttachment(id, index, { bytes, mimeType }) {
    const row = this.get(id),
      previous = row.envelope.attachments[index];
    if (!Number.isSafeInteger(index) || index < 0 || !previous) throw new Error("invalid_attachment_index");
    if (previous.status !== "unavailable") throw new Error("attachment_already_available");
    if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > MAX_MEDIA_BYTES || typeof mimeType !== "string")
      throw new Error("invalid_attachment");
    const total = row.envelope.attachments.reduce((n, a) => n + (a.status === "available" ? a.size : 0), 0);
    if (total + bytes.length > MAX_MEDIA_BYTES) throw new Error("invalid_attachment");
    const metadata = {
      status: "available",
      name: "recovered-recording",
      mimeType,
      path: join(this.dir, "resources", id, String(index)),
      size: bytes.length,
      sha256: digest(bytes),
      recovered: true,
    };
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare("INSERT INTO resources(feedback_id,position,bytes) VALUES (?,?,?)").run(id, index, bytes);
      this.db
        .prepare("INSERT INTO recovered_resources(feedback_id,position,metadata) VALUES (?,?,?)")
        .run(id, index, JSON.stringify(metadata));
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return this.get(id).envelope.attachments[index];
  }
  reconsiderRecoveredMedia(id, recoveredFrom) {
    const row = this.get(id),
      source = this.get(recoveredFrom);
    if (
      row.decision !== "needs_info" ||
      row.creationState ||
      row.actionPlan.length ||
      row.envelope.source.conversationId !== source.envelope.source.conversationId ||
      !source.envelope.attachments.some((a) => a.recovered)
    )
      throw new Error("media_reconsideration_not_allowed");
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db
        .prepare(
          "INSERT INTO media_recovery_decisions(feedback_id,decision,reason,recovered_from,at) VALUES (?,?,?,?,?)",
        )
        .run(id, row.decision, row.reason, recoveredFrom, new Date().toISOString());
      this.db
        .prepare(
          "UPDATE feedback SET decision=NULL,reason=NULL,searched=0 WHERE id=? AND decision='needs_info' AND creation_state IS NULL",
        )
        .run(id);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return this.get(id);
  }
  pending() {
    const r = this.db.prepare("SELECT id FROM feedback WHERE state='pending' ORDER BY rowid LIMIT 1").get();
    return r ? this.get(r.id) : null;
  }
  dispatched(id, event) {
    this.db.prepare("UPDATE feedback SET state='dispatched',hub_event=? WHERE id=?").run(event, id);
  }
  holdRouting(id, event) {
    this.db.prepare("UPDATE feedback SET state='routing_held',hub_event=? WHERE id=?").run(event, id);
  }
  heldRouting() {
    return this.db.prepare("SELECT id,hub_event FROM feedback WHERE state='routing_held'").all();
  }
  searched(id, actionKey = null) {
    const s = this.scope(id, actionKey);
    this.db.prepare(`UPDATE ${s.table} SET searched=1 WHERE ${s.where}`).run(...s.params);
  }
  decide(id, decision, reason, issue = null, actionKey = null) {
    const s = this.scope(id, actionKey),
      r = s.row;
    if (r.decision) {
      if (r.decision === decision && r.issueNumber === issue) return r;
      throw new Error("feedback_already_decided");
    }
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const changed = this.db
        .prepare(
          `UPDATE ${s.table} SET decision=?,reason=?,issue=?,creation_state=CASE WHEN ?='created' THEN 'created' ELSE creation_state END WHERE ${s.where} AND decision IS NULL`,
        )
        .run(decision, reason, issue, decision, ...s.params).changes;
      if (!changed) throw new Error("feedback_already_decided");
      if (decision === "created") this.queueCard(id, actionKey);
      if (actionKey !== null) this.finishPlan(id);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return this.scope(id, actionKey).row;
  }
  queueCard(id, actionKey = null) {
    const r = this.scope(id, actionKey).row;
    if (r.decision !== "created" || !Number.isSafeInteger(r.issueNumber) || r.issueNumber < 1)
      throw new Error("created_issue_required");
    if (actionKey === null)
      this.db.prepare("INSERT OR IGNORE INTO issue_cards(feedback_id,issue) VALUES (?,?)").run(id, r.issueNumber);
    else
      this.db
        .prepare("INSERT OR IGNORE INTO action_issue_cards(feedback_id,action_key,issue) VALUES (?,?,?)")
        .run(id, actionKey, r.issueNumber);
  }
  nextCard() {
    return this.db
      .prepare(
        `SELECT feedback_id,issue,state,payload,message_id,NULL AS action_key,0 AS lane,rowid AS position
      FROM issue_cards WHERE state='pending' UNION ALL
      SELECT feedback_id,issue,state,payload,message_id,action_key,1 AS lane,rowid AS position
      FROM action_issue_cards WHERE state='pending' ORDER BY lane,position LIMIT 1`,
      )
      .get();
  }
  cardScope(id, actionKey = null) {
    this.scope(id, actionKey);
    return actionKey === null
      ? { table: "issue_cards", where: "feedback_id=?", params: [id] }
      : { table: "action_issue_cards", where: "feedback_id=? AND action_key=?", params: [id, actionKey] };
  }
  prepareCard(id, payload, actionKey = null) {
    const s = this.cardScope(id, actionKey);
    this.db
      .prepare(`UPDATE ${s.table} SET payload=? WHERE ${s.where} AND state='pending' AND payload IS NULL`)
      .run(payload, ...s.params);
  }
  claimCard(id, actionKey = null) {
    const s = this.cardScope(id, actionKey);
    return (
      this.db.prepare(`UPDATE ${s.table} SET state='sending' WHERE ${s.where} AND state='pending'`).run(...s.params)
        .changes > 0
    );
  }
  finishCard(id, state, messageId = null, actionKey = null) {
    const s = this.cardScope(id, actionKey);
    this.db
      .prepare(`UPDATE ${s.table} SET state=?,message_id=? WHERE ${s.where} AND state='sending'`)
      .run(state, messageId, ...s.params);
  }
  recoverCards() {
    this.db.prepare("UPDATE issue_cards SET state='uncertain' WHERE state='sending'").run();
    this.db.prepare("UPDATE action_issue_cards SET state='uncertain' WHERE state='sending'").run();
  }
  // Only transports that reconcile durable receipts before posting may retry uncertain sends.
  retryUnknownCards() {
    if (!this.platform.capabilities.includes("receipts")) throw Error("receipt_reconciliation_unavailable");
    return (
      this.db.prepare("UPDATE issue_cards SET state='pending' WHERE state='uncertain'").run().changes +
      this.db.prepare("UPDATE action_issue_cards SET state='pending' WHERE state='uncertain'").run().changes
    );
  }
  retryRejectedCards() {
    return (
      this.db.prepare("UPDATE issue_cards SET state='pending' WHERE state='rejected'").run().changes +
      this.db.prepare("UPDATE action_issue_cards SET state='pending' WHERE state='rejected'").run().changes
    );
  }
  cardCounts() {
    return Object.fromEntries(
      this.db
        .prepare(
          "SELECT state,COUNT(*) AS count FROM (SELECT state FROM issue_cards UNION ALL SELECT state FROM action_issue_cards) GROUP BY state",
        )
        .all()
        .map((r) => [r.state, r.count]),
    );
  }
  claimCreate(id, actionKey = null, draft = null) {
    const s = this.scope(id, actionKey);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const claimed =
        this.db
          .prepare(
            `UPDATE ${s.table} SET creation_state='creating' WHERE ${s.where} AND creation_state IS NULL AND decision IS NULL`,
          )
          .run(...s.params).changes > 0;
      if (claimed)
        this.db
          .prepare(
            "INSERT INTO issue_write_attempts(feedback_id,action_key,started_at,state,draft) VALUES (?,?,?,'started',?)",
          )
          .run(id, actionKey ?? "", new Date().toISOString(), draft ? JSON.stringify(draft) : null);
      this.db.exec("COMMIT");
      return claimed;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  writeAttempt(id, actionKey = null) {
    return this.db
      .prepare("SELECT * FROM issue_write_attempts WHERE feedback_id=? AND action_key=? ORDER BY id DESC LIMIT 1")
      .get(id, actionKey ?? "");
  }
  writeFailure(id, actionKey = null) {
    const a = this.writeAttempt(id, actionKey);
    return a && ["uncertain", "rejected"].includes(a.state)
      ? { outcome: a.state, attemptedAt: a.started_at, diagnostics: JSON.parse(a.error || "{}") }
      : null;
  }
  issueDraft(id, actionKey = null) {
    const a = this.db
      .prepare(
        "SELECT draft FROM issue_write_attempts WHERE feedback_id=? AND action_key=? AND draft IS NOT NULL ORDER BY id DESC LIMIT 1",
      )
      .get(id, actionKey ?? "");
    return a ? JSON.parse(a.draft) : null;
  }
  writeFailed(id, actionKey, failure) {
    const s = this.scope(id, actionKey);
    if (s.row.decision) return;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      let attempt = this.writeAttempt(id, actionKey);
      if (!attempt) {
        this.db
          .prepare("INSERT INTO issue_write_attempts(feedback_id,action_key,started_at,state) VALUES (?,?,?,'started')")
          .run(id, actionKey ?? "", new Date().toISOString());
        attempt = this.writeAttempt(id, actionKey);
      }
      this.db
        .prepare("UPDATE issue_write_attempts SET state=?,error=?,finished_at=? WHERE id=?")
        .run(failure.outcome, JSON.stringify(failure.diagnostics), new Date().toISOString(), attempt.id);
      this.db
        .prepare(`UPDATE ${s.table} SET creation_state=? WHERE ${s.where} AND decision IS NULL`)
        .run(failure.outcome === "rejected" ? null : "uncertain", ...s.params);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  writeSucceeded(id, actionKey, number) {
    const attempt = this.writeAttempt(id, actionKey);
    if (attempt)
      this.db
        .prepare("UPDATE issue_write_attempts SET state='created',issue=?,finished_at=? WHERE id=?")
        .run(number, new Date().toISOString(), attempt.id);
  }
  authorizeIssueRetry(id, actionKey, reason, checked) {
    const s = this.scope(id, actionKey);
    if (s.row.decision || s.row.creationState !== "uncertain") throw new Error("issue_recovery_not_allowed");
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const changed = this.db
        .prepare(
          `UPDATE ${s.table} SET creation_state=NULL WHERE ${s.where} AND decision IS NULL AND creation_state='uncertain'`,
        )
        .run(...s.params).changes;
      if (!changed) throw new Error("issue_recovery_not_allowed");
      this.db
        .prepare("INSERT INTO issue_write_recoveries(feedback_id,action_key,at,reason,checked) VALUES (?,?,?,?,?)")
        .run(id, actionKey ?? "", new Date().toISOString(), reason, checked);
      const attempt = this.writeAttempt(id, actionKey);
      if (attempt)
        this.db.prepare("UPDATE issue_write_attempts SET state='retry_authorized' WHERE id=?").run(attempt.id);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return { retryAuthorized: true, deliveryId: id, actionKey };
  }
  uncertain(id, actionKey = null) {
    const s = this.scope(id, actionKey);
    this.db
      .prepare(`UPDATE ${s.table} SET creation_state='uncertain' WHERE ${s.where} AND decision IS NULL`)
      .run(...s.params);
  }
  counts() {
    return Object.fromEntries(
      this.db
        .prepare("SELECT state,COUNT(*) AS count FROM feedback GROUP BY state")
        .all()
        .map((r) => [r.state, r.count]),
    );
  }
  close() {
    this.db.close();
  }
}

export async function dispatchOne(inbox, config, fetchImpl = fetch) {
  if (source(config.eventType).eventType !== inbox.eventType) throw Error("feedback_route_mismatch");
  const row = inbox.pending();
  if (!row) return false;
  check(config, row.envelope.source, "chat");
  // Only a standalone liveness check can bypass dispatch. Preserve requests with other content.
  const { message, attachments } = row.envelope;
  if (
    source(inbox.eventType).capabilities.includes("progress") &&
    config.progress?.localPing &&
    message.type === "text" &&
    !attachments.length &&
    /^(?:@_user_1\s*)?(?:还活着吗|在吗|在线吗|还在吗|还在线吗|ping)[?？!！。]*$/iu.test(message.text.trim())
  ) {
    inbox.db
      .prepare(
        "UPDATE feedback SET state='local_ping',decision='ignored',reason='在线状态查询' WHERE id=? AND state='pending'",
      )
      .run(row.deliveryId);
    return { status: "local_ping" };
  }
  const queryRule =
    source(inbox.eventType).queryType && config.bugGovernance?.queryRule && statusRequest(row.envelope)
      ? config.bugGovernance.queryRule
      : null;
  const response = await fetchImpl(new URL("/v1/events", config.hubUrl), {
    method: "POST",
    headers: {
      authorization: `Bearer ${config.sourceToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      id: row.deliveryId,
      type: queryRule ? source(inbox.eventType).queryType : inbox.eventType,
      subject: row.envelope.source.conversationId,
      summary: queryRule ? "Bug 状态查询" : source(inbox.eventType).label + "反馈，等待 AI 判断",
      detail: JSON.stringify({ deliveryId: row.deliveryId }),
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error("autoloop_dispatch_failed");
  const receipt = await response.json();
  if (!Number.isInteger(receipt.event) || receipt.event < 1) throw new Error("autoloop_invalid_receipt");
  if (!receipt.routed?.includes(queryRule || config.rule)) {
    inbox.holdRouting(row.deliveryId, receipt.event);
    return { status: "routing_held" };
  }
  inbox.dispatched(row.deliveryId, receipt.event);
  return { status: "autoloop_dispatched" };
}

export async function reconcileRouting(inbox, config, fetchImpl = fetch) {
  let resumed = 0;
  for (const row of inbox.heldRouting()) {
    const response = await fetchImpl(new URL(`/v1/events/${row.hub_event}`, config.hubUrl), {
      method: "GET",
      headers: { authorization: `Bearer ${config.sourceToken}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error("routing_reconciliation_failed");
    const current = await response.json();
    const expected =
      source(inbox.eventType).queryType && config.bugGovernance?.queryRule && statusRequest(inbox.get(row.id).envelope)
        ? config.bugGovernance.queryRule
        : config.rule;
    if (current.event === row.hub_event && current.runs?.some((run) => run.rule === expected)) {
      inbox.dispatched(row.id, row.hub_event);
      resumed++;
    }
  }
  return { resumed, held: inbox.heldRouting().length };
}

export function createIngress({ inbox, token, respond, control, config, revision, maxBody = MAX_BODY }) {
  if (!token) throw new Error("ingress_token_required");
  const expected = Buffer.from(`Bearer ${token}`);
  return createServer(async (req, res) => {
    const reply = (status, value) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    };
    const auth = Buffer.from(req.headers.authorization || "");
    if (auth.length !== expected.length || !timingSafeEqual(auth, expected))
      return reply(401, { error: "unauthorized" });
    if (req.method === "GET" && req.url === "/health")
      return reply(200, {
        ok: true,
        revision,
        queue: inbox.counts(),
        cards: inbox.cardCounts(),
      });
    if (req.method !== "POST" || req.url !== source(inbox.eventType).path) return reply(404, { error: "not_found" });
    if (Number(req.headers["content-length"] || 0) > maxBody) return reply(413, { error: "request_too_large" });
    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > maxBody) {
          reply(413, { error: "request_too_large" });
          return;
        }
        chunks.push(chunk);
      }
      const e = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      if (req.headers["idempotency-key"] !== e.deliveryId) throw new Error("idempotency_key_mismatch");
      if (config && e.schema !== "ops.confirm.v1") check(config, e.source, "chat");
      const acknowledge = async (result) => {
        const value = await result;
        await globalThis.autoloopPersist?.();
        reply(200, value);
      };
      if (e.schema === "ops.control.v1") {
        if (!control || !config?.access?.direct) throw Error("invalid_control");
        return await acknowledge(control(e));
      }
      if (respond && e.schema === "ops.confirm.v1") return await acknowledge(respond(e));
      await acknowledge(admit(config, inbox, e));
    } catch (error) {
      const known = /^(invalid_|unauthorized_|delivery_conflict|idempotency_)/.test(error.message);
      reply(known || error instanceof SyntaxError ? 400 : 500, {
        error: known ? error.message : "intake_failed",
      });
    }
  });
}

export function admit(config, inbox, e) {
  const receipt = inbox.accept(e);
  if (receipt?.accepted && config?.reviewHook)
    try {
      void capture(config, {
        event: "receive",
        id: e.deliveryId,
        text: e.message?.text,
        at: Date.now(),
        rights: snapshot(config, e.source),
      });
    } catch {
      console.error("review_snapshot_unavailable");
    }
  return receipt;
}
