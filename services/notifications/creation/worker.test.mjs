// Retrying an unconfirmed send can recover the original message without changing its contents.
import test from "node:test";
import assert from "node:assert/strict";
import { publish } from "./worker.mjs";
import { creationView } from "./view.mjs";
const row = { id: "key", revision: "2", status: "failed", created_at: "2026-01-01T16:00:00Z", pet_name: "猫" };
test("ambiguous receipt is saved then patched before acknowledging the latest revision", async () => {
  const calls = [];
  await publish(
    { ...row, attempted: new Date() },
    async (m) => {
      calls.push(m.ref);
      return "saved";
    },
    async (ref) => calls.push("store " + ref),
  );
  assert.deepEqual(calls, [undefined, "store saved", "saved"]);
});
test("failed patch never falls back to a new message", async () => {
  const calls = [];
  await assert.rejects(
    publish({ ...row, ref: "saved" }, async (m) => {
      calls.push(m.ref);
      throw Error("retry");
    }),
  );
  assert.deepEqual(calls, ["saved"]);
});
test("A2UI shows Beijing time and no raw identifiers or invented telemetry", () => {
  const { view, tone } = creationView({ ...row, user_id: "private-data" });
  const text = JSON.stringify(view);
  assert.match(text, /2026-01-02 00:00:00/);
  assert.match(text, /未上报/);
  assert.doesNotMatch(text, /private-data/);
  assert.equal(tone, "error");
});
