// Private evidence must not escape into benchmarks, and skipped or unauthorized repairs are never successes.
import test from "node:test";
import assert from "node:assert/strict";
import { runBenchmark } from "../bug-review-benchmark.mjs";
test("benchmark covers all decision gates and compares actual traces without private fields", () => {
  const sample = {
    id: "a".repeat(64),
    decision: "hold",
    claimed: 1,
    at: 1,
    note: "不可外发",
    repo: "private",
    eligible: true,
  };
  const result = runBenchmark([sample, { ...sample, id: "b".repeat(64), claimed: null, decision: "approve" }]);
  assert.equal(result.matrix.failed, 0);
  assert.ok(result.matrix.total >= 30);
  assert.equal(result.live.failed, 1);
  assert.equal(result.live.pending, 1);
  assert.ok(!JSON.stringify(result).includes(sample.note));
});
test("only completed JSON runs yield phase usage, never command text or invented zeroes", async () => {
  const { readRun } = await import("../bug-repair.mjs");
  const text = JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: '{"verified":true}' } });
  assert.throws(() => readRun(text));
  const result = readRun(
    text +
      "\n" +
      JSON.stringify({ type: "turn.completed", usage: { input_tokens: 11, output_tokens: 2, cached_input_tokens: 4 } }),
  );
  assert.deepEqual(result, { answer: { verified: true }, tokens: 13 });
  assert.equal(readRun(text + '\n{"type":"turn.completed"}').tokens, null);
});
