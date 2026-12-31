import { granted } from "../../../platforms/core/grants.mjs";
import { bindConfig } from "../../../platforms/core/policy.mjs";
import { readFileSync, statSync } from "node:fs";
import { Inbox } from "./intake.mjs";
import { FeedbackTools } from "./tools.mjs";

process.umask(0o077);
const args = process.argv.slice(2),
  options = {};
for (let i = 0; i < args.length; i++) {
  const name = args[i];
  if (name === "--retry-absent") options.retryAbsent = true;
  else if (name === "--without-attachments") options.withoutAttachments = true;
  else if (["--config", "--delivery-id", "--action-key", "--reason", "--draft-file"].includes(name) && args[i + 1])
    options[name.slice(2)] = args[++i];
  else throw new Error("invalid_recovery_argument");
}
if (!options.config || statSync(options.config).mode & 0o077) throw new Error("private_ai_config_required");
const config = bindConfig(JSON.parse(readFileSync(options.config, "utf8")));
if (!granted(config, "issues")) throw Error("platform_permission_denied");
const inbox = new Inbox(config.stateDir, config.allowedConversations, config.eventType);
try {
  const deliveryId = options["delivery-id"],
    actionKey = options["action-key"] ?? null;
  let draft = inbox.issueDraft(deliveryId, actionKey);
  if (options["draft-file"]) {
    if (statSync(options["draft-file"]).size > 30000) throw new Error("invalid_issue_draft");
    draft = JSON.parse(readFileSync(options["draft-file"], "utf8"));
  }
  if (options.retryAbsent && !draft) throw new Error("original_draft_required");
  if (options.retryAbsent && !Array.isArray(draft.attachments)) {
    if (options.withoutAttachments !== true) throw new Error("original_attachment_references_required");
    draft.attachments = [];
  }
  const tools = new FeedbackTools(inbox, config);
  const recovered = await tools.recoverIssue({
    deliveryId,
    actionKey,
    reason: options.reason,
    retryAbsent: options.retryAbsent,
  });
  const result = recovered.retryAuthorized
    ? await tools.createIssue({
        title: draft.title,
        body: draft.body,
        attachments: draft.attachments,
        deliveryId,
        actionKey,
      })
    : recovered;
  console.log(JSON.stringify({ decision: result.decision, issueNumber: result.issueNumber, actionKey }));
} catch (error) {
  console.error(JSON.stringify({ error: error.message, outcome: error.outcome, diagnostics: error.diagnostics }));
  process.exitCode = 1;
} finally {
  inbox.close();
}
