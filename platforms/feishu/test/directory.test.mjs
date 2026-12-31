// A shared chat may include external people or application identities. Never grant to either.
import test from "node:test";
import assert from "node:assert/strict";
import { directory } from "../identity.mjs";
test("directory paginates and filters by enterprise and human identity", async () => {
  const result = await directory({ appId: "cli_a", appSecret: "fake", tenant: "t", chats: ["oc_1"] }, async (url) => {
    if (url.includes("tenant_access_token")) return { tenant_access_token: "token" };
    if (!url.includes("/members")) return { code: 0, data: { name: "群" } };
    if (url.includes("page_token"))
      return { code: 0, data: { items: [{ member_id: "ou_in", tenant_key: "t", name: "成员" }] } };
    return {
      code: 0,
      data: {
        has_more: true,
        page_token: "next",
        items: [
          { member_id: "ou_bot", is_agent: true, tenant_key: "t" },
          { member_id: "ou_out", tenant_key: "other" },
        ],
      },
    };
  });
  assert.deepEqual(result, { members: [{ id: "ou_in", name: "成员" }], groups: [{ id: "oc_1", name: "群" }] });
});
