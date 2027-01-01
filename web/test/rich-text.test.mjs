import test from "node:test";
import assert from "node:assert/strict";
import { safeURL, validDiagram } from "../packages/templates/messages/policy.mjs";
test("report links and isolated embeds reject scripted or credentialed origins", () => {
  for (const u of ["javascript:alert(1)", "data:text/html,test", "//localhost", "https://user@x.co"])
    assert.equal(safeURL(u), undefined);
  assert.equal(safeURL("https://example.com", "embed"), undefined);
  assert.ok(safeURL("https://player.vimeo.com/video/5123", "embed"));
  assert.equal(safeURL("https://example.com/p.png", "image"), undefined);
  assert.ok(safeURL("/media/" + "a".repeat(64) + "/" + "b".repeat(64), "image"));
});
test("diagrams cannot enable scripts, external fetches or config", () => {
  assert.equal(validDiagram("flowchart TD\nA-->B"), true);
  for (const s of ["%%{init:{}}%%", 'click A href "javascript:bad"', "<img src=x>", "url(blob)"])
    assert.equal(validDiagram("flowchart TD\n" + s), false);
});
