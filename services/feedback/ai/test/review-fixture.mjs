// Keep approvals and outbox events in a real isolated SQLite transaction.
import { DatabaseSync } from "node:sqlite";
import { reviewStore } from "../bug-review.mjs";
export const base = "b".repeat(40);
export const proposal = {
  ready: true,
  root: "cause",
  evidence: "file",
  test: "case",
  next: "fix",
  gap: "",
  emergency: false,
  base,
  reproduction: "not_run",
  steps: "尚未运行",
  risk: "低",
  fix: "修复保存行为",
  scope: "保存按钮",
  estimate: "两处",
  symptom: "无法保存",
};
export function fixturePlans(c) {
  c.bugGovernance.ownerOpenId = "owner";
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE bug_pending(feedback TEXT,action TEXT,issue INTEGER, PRIMARY KEY(feedback,action,issue))");
  return reviewStore(db, c, { identity: (actor) => (actor === "owner" ? "test-owner" : null) });
}
