import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { z } from "zod";
import { deny } from "./access.mjs";
import { confirmationView, BugConfirmations, isReporter } from "../feishu-feedback/ai/bug-confirm.mjs";
const submission = z
  .object({
    choice: z.enum(["confirm", "cancel"]),
    impact: z.enum(["yes", "no"]).optional(),
    relation: z.enum(["same", "different", "new"]).optional(),
    note: z.string().max(200).optional(),
  })
  .strict();
export function openConfirmation(config, plan, actor, op, edits) {
  if (!config || plan.scope !== config.bugGovernance.target) deny();
  if (op !== "view" && op !== "answer") deny(400);
  const db = new DatabaseSync(join(config.stateDir, "feedback.sqlite"));
  try {
    const records = new BugConfirmations({ db }, config);
    const read = db.prepare("SELECT * FROM bug_drafts WHERE id=?");
    let row = read.get(plan.draft);
    if (!row) deny(404);
    const reporter = isReporter(config, row, actor);
    const expired = Date.now() - row.created > 86400000;
    const draft = JSON.parse(row.draft);
    if (op === "answer") {
      if (!reporter) deny();
      if (row.outcome || !row.ref || expired) deny(409);
      const result = submission.safeParse(edits);
      if (!result.success || (result.data.relation && !draft.issue) || (result.data.impact && draft.impact)) deny(400);
      if (!records.answer(row.ref, actor, result.data.choice, result.data))
        deny(read.get(plan.draft).outcome ? 409 : 400);
      row = read.get(plan.draft);
    }
    const result = row.outcome ? JSON.parse(row.outcome) : expired ? { choice: "expired" } : undefined;
    const { title, messages } = confirmationView(draft, result);
    return {
      status: 200,
      data: { title, document: true, surface: messages[0], canAnswer: Boolean(row.ref && reporter && !result) },
    };
  } finally {
    db.close();
  }
}
