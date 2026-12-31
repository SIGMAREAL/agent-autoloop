// A terminal stage on the wrong task or an expected animation cut must not become a user diagnosis.
import { test } from "node:test";
import assert from "node:assert/strict";
import { playback, taskEvidence } from "../bug-chain.mjs";
import { validateReadQuery } from "../production-data.mjs";
const clip = {
  operation: "clip:cut",
  traceId: "a".repeat(32),
  playback: { spanId: "c".repeat(16), frames: 3, firstWeight: 100, previousWeight: 0, blendMs: 0 },
};
test("requires correlated presented frames and does not send spans to the card", () => {
  const result = playback(clip, "interaction");
  assert.match(result.detail, /0 毫秒/);
  assert.equal(result.level, "boundary");
  assert.doesNotMatch(JSON.stringify(result), /aaaa|cccc/);
  assert(!playback({ ...clip, traceId: "x" }, "interaction"));
  assert(!playback({ ...clip, playback: { ...clip.playback, previousWeight: 55 } }, "interaction"));
  assert(!playback(clip, "feeding"));
});
const task = {
  stage: "archive",
  archived: false,
  stored: false,
  failure: "postcard_archive_failed",
  result: "failed",
  status: "failed",
  code: "postcard_archive_failed",
  gateway: "completed",
  current: true,
};
const read = (rows, complete = true) =>
  taskEvidence("travel", "SELECT 1", async (sql) => {
    validateReadQuery(sql);
    return { rows, complete };
  });
test("archival failure requires one job and consistent evidence, never absence of a worker heartbeat", async () => {
  assert.equal((await read([task])).level, "direct");
  for (const rows of [
    [task, task],
    [{ ...task, archived: true }],
    [{ ...task, code: "unknown" }],
    [{ ...task, current: false }],
    [],
  ])
    assert.notEqual((await read(rows))?.level, "direct");
  assert(!(await read([task], false)));
});
test("generation retries narrow the stage only when the recorded attempt budget was exhausted", async () => {
  const sample = { stage: "texture", attempts: "3", budget: "3", result: "failed" };
  const evidence = async (r) =>
    taskEvidence("creation", "SELECT 1", async (sql) => {
      validateReadQuery(sql);
      return { rows: [r] };
    });
  assert.equal((await evidence(sample)).level, "boundary");
  assert(!(await evidence({ ...sample, result: "succeeded" })));
  assert(!(await evidence({ ...sample, attempts: "2" })));
});
test("explanations follow the actual selection pool and transition rule without leaking keys", () => {
  const facts = {
    traceId: "aa".repeat(16),
    operation: "clip:repeat",
    playback: {
      spanId: "aa".repeat(8),
      frames: 3,
      repeat: 4,
      sameDecision: true,
      choice: { offered: 5, matched: 3, pool: 1, rule: "only" },
    },
  };
  assert.match(playback(facts, "interaction").detail, /5.*3.*1/);
  facts.playback.choice.pool = 7;
  assert.doesNotMatch(playback(facts, "interaction").detail, /候选/);
  const cut = {
    ...facts,
    operation: "clip:cut",
    playback: { ...facts.playback, transition: "ground", blendMs: 0, firstWeight: 100, previousWeight: 0 },
  };
  assert.match(playback(cut, "interaction").detail, /地面/);
  assert.equal(playback(cut, "interaction").level, "boundary");
});
