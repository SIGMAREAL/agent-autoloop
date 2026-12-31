// Follow-up messages must not overtake the question they refer to after a backlog or restart.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { nextIncoming } from "../queue.mjs";
test("incoming files retain message chronology instead of hash order, including same-millisecond messages", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "slack-order-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const save = (name, id, at) =>
    writeFileSync(
      join(dir, name.repeat(64) + ".json"),
      JSON.stringify({ normalized: { source: { createdAt: at, messageId: id } }, files: [] }),
    );
  save("a", "1797500000.123457", "1797500000123");
  save("f", "1797500000.123456", "1797500000123");
  save("b", "1797500000.124000", "1797500000124");
  const first = nextIncoming(dir);
  assert.equal(first.normalized.source.messageId, "1797500000.123456");
  rmSync(first.path);
  assert.equal(nextIncoming(dir).normalized.source.messageId, "1797500000.123457");
});
