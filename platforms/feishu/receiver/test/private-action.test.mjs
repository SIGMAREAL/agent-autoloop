// Never forward a button from another tenant or let it choose the sender or inject a mutation.
import { test } from "node:test";
import assert from "node:assert/strict";
import { privateAction } from "../src/bug-action.mjs";
test("callback pins tenant, choice, direct member and original message", async () => {
  const config = { appId: "cli_app", memberDirect: { tenantKey: "ours" } };
  const e = {
    app_id: config.appId,
    event_id: "evt",
    operator: { open_id: "ou_one", tenant_key: "ours" },
    context: { open_message_id: "om_x" },
    action: {
      tag: "button",
      value: { control: "a".repeat(64), rev: "f".repeat(32), choice: "confirm", body: "extra" },
    },
  };
  const rows = [],
    send = (x) => rows.push(x);
  for (const bad of [
    { ...e, app_id: "foreign" },
    { ...e, operator: { ...e.operator, tenant_key: "foreign" } },
    { ...e, context: {} },
  ])
    await privateAction(bad, config, "ou_owner", send);
  assert.equal(rows.length, 0);
  await privateAction(e, config, "ou_owner", send);
  assert.equal(rows[0].source.memberUser, "ou_one");
  assert.equal(rows[0].ref, "om_x");
  assert.equal(rows[0].body, undefined);
});
