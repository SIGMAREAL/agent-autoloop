// Refresh and filtering must not mix equal PR numbers across repositories or trust a title as a link.
import test from "node:test";
import assert from "node:assert/strict";
import { filterPulls, pullUrl } from "../packages/templates/components/pulls.mjs";
test("repository, author, status and local date combine with text", () => {
  const rows = [
    ["org/a", "#9", "Alice", "新版本", "草稿", "2027-01-02 11:00"],
    ["org/b", "#9", "Bob", "修复", "已合并", "2027-01-01 16:00"],
  ];
  assert.deepEqual(filterPulls(rows, ["org/a", "", "Alice", "", "草稿", "2027-01-02"], "版本"), [rows[0]]);
  assert.equal(filterPulls(rows, ["org/a", "", "Bob"], "").length, 0);
  assert.equal(pullUrl(rows[1]), "https://github.com/org/b/pull/9");
  assert.equal(pullUrl(["evil.com/x?url=1", "#9"]), null);
});
