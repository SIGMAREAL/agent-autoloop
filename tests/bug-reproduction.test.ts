// The offline browser harness must not enable browser automation in any other business module.
import test from "node:test";
import assert from "node:assert/strict";
import { checkImports } from "../scripts/lint-platforms.ts";
test("Playwright is limited to the isolated browser driver", () => {
  for (const path of [
    "services/feedback/ai/bug-browser.mjs",
    "services/feedback/ai/bug-repair.mjs",
    "services/other/bug-browser.mjs",
  ]) {
    const errors: string[] = [];
    checkImports(path, 'const {chromium}=require("playwright");', errors);
    assert.equal(errors.length, path === "services/feedback/ai/bug-browser.mjs" ? 0 : 1);
  }
});
