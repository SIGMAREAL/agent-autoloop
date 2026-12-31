// Leading zeroes and formula-like cells must remain literal strings in Excel.
import { test } from "node:test";
import assert from "node:assert/strict";
import { workbook } from "../packages/templates/workbook.mjs";
test("Excel export uses literal string cells and escapes markup", async () => {
  const data = await workbook([
    ["邀请码", "来源"],
    ["0012", "=1+2&A"],
  ]);
  const raw = await data.text();
  assert.ok(raw.startsWith("PK"));
  assert.match(raw, /0012/);
  assert.match(raw, /=1\+2&amp;A/);
  assert.doesNotMatch(raw, /<f>/);
});
