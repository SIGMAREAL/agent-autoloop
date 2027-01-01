// The offline browser harness must not enable browser automation in any other business module.
import test from "node:test";
import assert from "node:assert/strict";
import { checkImports } from "../scripts/lint-platforms.ts";
test("Playwright and the project Vite compiler are limited to the isolated browser driver", () => {
  for (const path of [
    "services/feedback/ai/bug-browser.mjs",
    "services/feedback/ai/bug-repair.mjs",
    "services/other/bug-browser.mjs",
  ]) {
    for (const name of ["playwright", "vite", "@tailwindcss/vite"]) {
      const errors: string[] = [];
      checkImports(path, 'const tool=require("' + name + '");', errors);
      assert.equal(errors.length, path === "services/feedback/ai/bug-browser.mjs" ? 0 : 1);
    }
  }
});
