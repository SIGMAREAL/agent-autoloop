// Reject model-chosen local files and attachment writes from another delivery.
import test from "node:test";
import assert from "node:assert/strict";
import { AssetTools } from "../assets.mjs";
test("only the current message can supply file bytes and request the upload", async () => {
  const id = "1".repeat(64);
  const sent = [];
  const tools = new AssetTools(
    {
      get: () => ({ envelope: { message: { text: "请将这个保存到素材库" }, attachments: [{ status: "available" }] } }),
      readAttachment: () => Buffer.from("real"),
    },
    { put: async (path, b) => sent.push([path, String(b)]) },
    () => [id],
  );
  await assert.rejects(tools.upload({ deliveryId: "2".repeat(64), index: 0, path: "x" }));
  await tools.upload({ deliveryId: id, index: 0, path: "产品/照片.jpg" });
  assert.deepEqual(sent, [["产品/照片.jpg", "real"]]);
});
