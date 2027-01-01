import { catalog, verifyRepository } from "./bug-repositories.mjs";
import { owner, bindOwner, destinations } from "./issue-routes.mjs";
import { readFileSync } from "node:fs";
import { isBug } from "./governance.mjs";
import { createMediaIssue, readVideoFrames, mediaExtensions, checkMediaProgram } from "./media.mjs";
import { ghRequest, githubFailure } from "./github.mjs";
export { ghRequest } from "./github.mjs";

export const privateData = (value) =>
  /(?:\b(?:xox[baprs]-|xapp-)[A-Za-z0-9-]{12,}|https:\/\/(?:app\.slack\.com\/client\/|files\.slack\.com\/files-pri\/|[A-Za-z0-9-]+\.slack\.com\/archives\/)|\b(?:cli|oc|ou|om)_[A-Za-z0-9_]+\b|https:\/\/open\.feishu\.cn\/open-apis\/bot\/v2\/hook\/|https:\/\/(?:[a-z0-9-]+\.)*(?:feishu\.cn|larksuite\.com)\/(?:docx|wiki|minutes|notes|doc|sheets|base)\/|\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b|(?<!\d)1[3-9]\d{9}(?!\d)|\b(?:sk-|ghp_|github_pat_)[A-Za-z0-9_-]{12,}|Bearer\s+[A-Za-z0-9._-]{12,})/i.test(
    value,
  ) || /\b[UTCGDB](?=[A-Z0-9]*[0-9])[A-Z0-9]{8,}\b/.test(value);

export class FeedbackTools {
  constructor(
    inbox,
    { repo, issueRoutes, bugGovernance, github = ghRequest, multiIssue = false, media, mediaCreate = createMediaIssue },
  ) {
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo || "")) throw new Error("invalid_repository");
    this.inbox = inbox;
    this.bugsOnly = Boolean(bugGovernance);
    this.confirmation = Boolean(bugGovernance?.confirmation);
    this.historyFile = bugGovernance?.historyFile;
    this.bugGovernance = bugGovernance;
    this.routing = { repo, issueRoutes: bugGovernance && !bugGovernance.repositories ? undefined : issueRoutes };
    if (bugGovernance?.repositories) catalog({ ...this.routing, bugGovernance });
    this.repo = repo;
    this.github = github;
    this.path = `repos/${repo}/issues`;
    this.multiIssue = multiIssue === true;
    this.media = media;
    this.mediaCreate = mediaCreate;
  }
  readVideoFrames(args) {
    return readVideoFrames(this.inbox, args, this.media);
  }
  scope(deliveryId, actionKey = null) {
    if (actionKey !== null && !this.multiIssue) throw new Error("multiple_actions_disabled");
    return this.inbox.scope(deliveryId, actionKey).row;
  }
  async planActions({ deliveryId, actions }) {
    if (!this.multiIssue) throw new Error("multiple_actions_disabled");
    const row = this.inbox.planActions(deliveryId, actions);
    return { deliveryId, decision: row.decision, actionPlan: row.actionPlan, issueNumbers: row.issueNumbers };
  }
  historicalCandidates(text) {
    if (!this.historyFile) return [];
    try {
      const history = JSON.parse(readFileSync(this.historyFile, "utf8"));
      if (history.repo !== this.repo) return [];
      const lower = text.toLowerCase();
      return history.cases
        .filter(({ title, number }) => {
          if (!Number.isSafeInteger(number) || typeof title !== "string") return false;
          const name = title.toLowerCase();
          for (let i = 0; i + 4 <= name.length; i++) if (lower.includes(name.slice(i, i + 4))) return true;
          return false;
        })
        .slice(0, 5)
        .map(({ number, title }) => ({ number, title }));
    } catch {
      // An unavailable history snapshot must not prevent reading the report.
      return [];
    }
  }
  readFeedback({ deliveryId }) {
    const row = this.inbox.get(deliveryId);
    const content = [
      {
        type: "text",
        text: JSON.stringify({
          ...row.envelope,
          source: { ...row.envelope.source, reporterKey: undefined, actorKey: undefined },
          ...(this.bugsOnly
            ? {
                bugContext: {
                  related: this.inbox.relatedReports(row.envelope),
                  candidates: this.historicalCandidates(row.envelope.message.text),
                },
              }
            : {}),
          decision: row.decision,
          issueNumber: row.issueNumber,
          issueNumbers: row.issueNumbers,
          actionPlan: row.actionPlan,
          creationState: row.creationState,
          writeFailure: row.writeFailure,
        }),
      },
    ];
    for (const [index, a] of row.envelope.attachments.entries()) {
      if (a.status !== "available") continue;
      const bytes = this.inbox.readAttachment(deliveryId, index);
      if (["image/png", "image/jpeg", "image/gif", "image/webp"].includes(a.mimeType))
        content.push({
          type: "image",
          mimeType: a.mimeType,
          data: bytes.toString("base64"),
        });
      else if (bytes.length <= 30_000) {
        try {
          const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
          if (!text.includes("\0"))
            content.push({
              type: "text",
              text: JSON.stringify({ untrustedAttachment: a.name, text }),
            });
        } catch {
          /* Binary attachment remains available by its private path. */
        }
      }
    }
    return { content };
  }
  inRepo(repo) {
    return Object.assign(Object.create(this), { repo, path: "repos/" + repo + "/issues", routed: true });
  }
  async findIssues({ deliveryId, query = "", actionKey = null, area }) {
    this.scope(deliveryId, actionKey);
    if (typeof query !== "string" || query.length > 200 || /[:\r\n]/.test(query) || privateData(query))
      throw new Error("invalid_search");
    if (!this.routed && this.routing.issueRoutes) {
      const repo = bindOwner(this.inbox, this.routing, deliveryId, actionKey, area);
      const matches = await this.inRepo(repo).findIssues({ deliveryId, query, actionKey });
      return matches.map((i) => ({ ...i, repository: repo }));
    }
    let issues;
    if (query.trim()) {
      const result = await this.github("GET", "search/issues", {
        q: `repo:${this.repo} is:issue ${query}`,
        per_page: "30",
        sort: "updated",
      });
      issues = result.items;
    } else
      issues = await this.github("GET", this.path, {
        state: "all",
        sort: "updated",
        per_page: "50",
      });
    if (!Array.isArray(issues)) throw new Error("github_invalid_response");
    this.inbox.searched(deliveryId, actionKey);
    return issues
      .filter((i) => !i.pull_request)
      .map((i) => ({
        number: i.number,
        title: i.title,
        state: i.state,
        url: i.html_url,
        body: String(i.body || "").slice(0, 3000),
      }));
  }
  async readIssue({ issueNumber, area }) {
    if (area !== undefined) {
      const map = destinations(this.routing);
      if (!Object.hasOwn(map, area)) throw Error("invalid_feedback_area");
      return this.inRepo(map[area]).readIssue({ issueNumber });
    }
    if (!Number.isSafeInteger(issueNumber) || issueNumber < 1) throw new Error("invalid_issue_number");
    const issue = await this.github("GET", `${this.path}/${issueNumber}`);
    if (issue.pull_request) throw new Error("issue_required");
    return {
      number: issue.number,
      title: issue.title,
      state: issue.state,
      url: issue.html_url,
      body: String(issue.body || "").slice(0, 30_000),
    };
  }
  async scanWrite(deliveryId, actionKey = null) {
    const marker = `<!-- petwins-feedback:${deliveryId}${actionKey === null ? "" : ":" + actionKey} -->`;
    const sourceTime = Number(this.inbox.get(deliveryId).envelope.source.createdAt);
    let checked = 0;
    for (let page = 1; page <= 20; page++) {
      const issues = await this.github("GET", this.path, {
        state: "all",
        sort: "created",
        direction: "desc",
        per_page: "100",
        page: String(page),
      });
      if (!Array.isArray(issues)) throw new Error("github_invalid_response");
      checked += issues.length;
      const match = issues.find((i) => !i.pull_request && String(i.body || "").includes(marker));
      if (match) return { match, checked, complete: true };
      if (issues.length < 100 || (sourceTime > 0 && Date.parse(issues.at(-1)?.created_at) < sourceTime))
        return { match: null, checked, complete: true };
    }
    return { match: null, checked, complete: false };
  }
  async reconcile(deliveryId, actionKey = null) {
    const { match } = await this.scanWrite(deliveryId, actionKey);
    if (match) {
      this.inbox.writeSucceeded(deliveryId, actionKey, match.number);
      return this.inbox.decide(deliveryId, "created", "Confirmed GitHub write", match.number, actionKey);
    }
    throw new Error("issue_write_uncertain");
  }
  // Operator-only entry: deliberately not registered as a model tool.
  async recoverIssue({ deliveryId, actionKey = null, retryAbsent = false, reason }) {
    if (!this.routed) {
      const repo = owner(this.inbox.db, this.routing, deliveryId, actionKey);
      if (this.routing.issueRoutes || repo !== this.repo) {
        const result = await this.inRepo(repo).recoverIssue(arguments[0]);
        return { ...result, repository: repo };
      }
    }
    const row = this.scope(deliveryId, actionKey);
    if (!this.inbox.allowed.has(this.inbox.get(deliveryId).envelope.source.conversationId))
      throw new Error("unauthorized_conversation");
    if (row.decision === "created") return row;
    if (row.decision || row.creationState !== "uncertain") throw new Error("issue_recovery_not_allowed");
    if (typeof reason !== "string" || !reason.trim() || reason.length > 1500)
      throw new Error("recovery_reason_required");
    const { match, checked, complete } = await this.scanWrite(deliveryId, actionKey);
    if (match) {
      this.inbox.writeSucceeded(deliveryId, actionKey, match.number);
      return this.inbox.decide(
        deliveryId,
        "created",
        "Confirmed GitHub write during recovery",
        match.number,
        actionKey,
      );
    }
    if (!complete) throw new Error("issue_readback_incomplete");
    if (retryAbsent !== true) throw new Error("operator_retry_confirmation_required");
    return this.inbox.authorizeIssueRetry(deliveryId, actionKey, reason, checked);
  }
  async createIssue({ deliveryId, title, body, actionKey = null, attachments = [] }) {
    if (!this.routed) {
      const repo = owner(this.inbox.db, this.routing, deliveryId, actionKey);
      if (this.routing.issueRoutes || repo !== this.repo) {
        const result = await this.inRepo(repo).createIssue(arguments[0]);
        return { ...result, repository: repo };
      }
    }
    if (this.confirmation) throw Error("confirmation_required");
    if (this.bugGovernance?.repositories) {
      const area = owner(this.inbox.db, this.routing, deliveryId, actionKey);
      if (!this.routed || area !== this.repo) throw Error("bug_route_required");
      verifyRepository(this, await this.github("GET", "repos/" + this.repo));
    }
    if (this.bugsOnly && attachments.length) throw Error("redaction_required");
    if (
      this.routing.issueRoutes &&
      this.repo === this.routing.issueRoutes.assistant &&
      (attachments.length ||
        /https?:\/\/|a2ui:[a-f\d]{64}|(?:确认操作|确认权限) [a-f\d]+|[a-f0-9]{64}/i.test(title + " " + body))
    )
      throw Error("redaction_required");
    if (this.bugsOnly && !isBug(title)) throw Error("bug_title_required");
    const row = this.scope(deliveryId, actionKey);
    if (row.decision === "created") return row;
    if (row.decision) throw new Error("feedback_already_decided");
    if (!row.searched) throw new Error("duplicate_search_required");
    if (
      typeof title !== "string" ||
      !title.trim() ||
      title.length > 200 ||
      typeof body !== "string" ||
      !body.trim() ||
      body.length > 20_000
    )
      throw new Error("invalid_issue_draft");
    if (privateData(title + "\n" + body)) throw new Error("private_data_in_issue");
    if (!Array.isArray(attachments) || attachments.length > 10) throw new Error("invalid_issue_attachments");
    const conversation = this.inbox.get(deliveryId).envelope.source.conversationId;
    const seen = new Set();
    const files = attachments
      .map((ref) => {
        if (!Number.isSafeInteger(ref.index) || ref.index < 0) throw new Error("invalid_attachment_index");
        const source = this.inbox.get(ref.deliveryId);
        if (source.envelope.source.conversationId !== conversation) throw new Error("attachment_conversation_mismatch");
        const item = source.envelope.attachments[ref.index];
        if (item?.status !== "available" || !mediaExtensions[item.mimeType])
          throw new Error("unsupported_issue_attachment");
        if (!this.media?.ghProgram) throw new Error("media_program_required");
        const bytes = this.inbox.readAttachment(ref.deliveryId, ref.index);
        if (seen.has(item.sha256)) return null;
        seen.add(item.sha256);
        return { bytes, mimeType: item.mimeType };
      })
      .filter(Boolean);
    if (files.length && this.mediaCreate === createMediaIssue) await checkMediaProgram(this.media);
    if (
      !this.inbox.claimCreate(deliveryId, actionKey, {
        title,
        body,
        attachments: attachments.map((ref) => ({ deliveryId: ref.deliveryId, index: ref.index })),
      })
    ) {
      try {
        return await this.reconcile(deliveryId, actionKey);
      } catch (error) {
        if (row.creationState === "uncertain" && !row.writeFailure)
          this.inbox.writeFailed(deliveryId, actionKey, { ...githubFailure(error), outcome: "uncertain" });
        throw Object.assign(new Error("issue_write_uncertain"), {
          outcome: "uncertain",
          diagnostics: this.scope(deliveryId, actionKey).writeFailure?.diagnostics,
        });
      }
    }
    await globalThis.autoloopPersist?.();
    try {
      const draft = {
        title,
        body: `${body}\n\n<!-- petwins-feedback:${deliveryId}${actionKey === null ? "" : ":" + actionKey} -->`,
      };
      const issue = files.length
        ? await this.mediaCreate({ repo: this.repo, ...draft, files }, this.media)
        : await this.github("POST", this.path, draft);
      if (!Number.isSafeInteger(issue.number) || issue.number < 1) throw new Error("github_invalid_response");
      this.inbox.writeSucceeded(deliveryId, actionKey, issue.number);
      const result = this.inbox.decide(
        deliveryId,
        "created",
        issue.attachmentsComplete === false
          ? "Issue created; attachment upload incomplete"
          : "AI classified new feedback after duplicate search",
        issue.number,
        actionKey,
      );
      return {
        ...result,
        ...(files.length ? { attachmentStatus: issue.attachmentsComplete ? "uploaded" : "incomplete" } : {}),
      };
    } catch (error) {
      const failure = githubFailure(error);
      this.inbox.writeFailed(deliveryId, actionKey, failure);
      throw Object.assign(
        new Error(failure.outcome === "rejected" ? "issue_write_rejected" : "issue_write_uncertain"),
        failure,
      );
    }
  }
  async decide({ deliveryId, decision, reason, issueNumber = null, actionKey = null }) {
    if (!this.routed) {
      const repo = owner(this.inbox.db, this.routing, deliveryId, actionKey);
      if (this.routing.issueRoutes || repo !== this.repo) {
        const result = await this.inRepo(repo).decide(arguments[0]);
        return { ...result, repository: repo };
      }
    }
    if (this.confirmation && decision !== "ignored") throw Error("confirmation_required");
    if (
      !["ignored", "needs_info", "duplicate"].includes(decision) ||
      typeof reason !== "string" ||
      !reason.trim() ||
      reason.length > 1500
    )
      throw new Error("invalid_decision");
    if (
      this.bugsOnly &&
      ((decision === "duplicate" && !/^BUG:(report|repeat|followup)\b/.test(reason)) ||
        (decision === "needs_info" && !/^BUG:(gap|query)\b/.test(reason)))
    )
      throw Error("bug_evidence_required");
    const row = this.scope(deliveryId, actionKey);
    if (row.creationState) throw new Error("issue_write_uncertain");
    if (decision === "duplicate") {
      if (!row.searched) throw new Error("duplicate_search_required");
      await this.readIssue({ issueNumber });
    } else if (issueNumber !== null) throw new Error("invalid_decision");
    return this.inbox.decide(deliveryId, decision, reason, issueNumber, actionKey);
  }
}
