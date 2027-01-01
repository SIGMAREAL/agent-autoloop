// A transient connection failure must not consume an ordinary retry or replay work after a tool ran.
import { test } from "node:test";
import assert from "node:assert/strict";
import agent from "../plugins/codex-bridge/agent.ts";
test("only an explicit offline exit holds this endpoint, and normal usage limits still route", () => {
  const until = agent.read("", 75, "").limitedUntil;
  assert.ok(until && Date.parse(until) > Date.now());
  assert.equal(agent.read("", 1, "ordinary failure").limitedUntil, undefined);
  assert.equal(agent.read("", null, "").limitedUntil, undefined);
  assert.ok(
    agent.read(
      JSON.stringify({ type: "turn.failed", error: { message: "You've hit your usage limit. Try again later." } }),
      1,
      "",
    ).limitedUntil,
  );
  assert.equal(agent.read(JSON.stringify({ type: "turn.completed" }), 75, "").limitedUntil, undefined);
});
test("a lost acknowledgement after a write blocks retries even on a quota error", () => {
  const seen = agent.read(
    JSON.stringify({ type: "turn.failed", error: { message: "You've hit your usage limit." } }),
    76,
    "",
  );
  assert.ok(seen.uncertain);
  assert.equal(seen.limitedUntil, undefined);
});
test("a crashed bridge with a write in flight remains uncertain even if it cannot publish its exit code", () => {
  const pending = '{"type":"bridge.guard"}\n';
  assert.equal(agent.read(pending, 1, "").uncertain, true);
  assert.equal(agent.read(pending, null, "").uncertain, true);
  assert.equal(agent.read(pending + '{"type":"bridge.verified"}\n', 0, "").uncertain, undefined);
});
