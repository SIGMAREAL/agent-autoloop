// Do not fetch arbitrary URLs, follow redirects, process oversized media or send the original file to Feishu.
import test from "node:test";
import assert from "node:assert/strict";
import { assetResolver } from "../previews.mjs";
const item = {
  url: "https://maozai-assets-api.zhuyuxiang2xpi.workers.dev/s/" + "a".repeat(43),
  index: 0,
  kind: "image",
  name: "a.png",
};
test("preview transport stays inside one signed snapshot", async () => {
  const urls = [];
  const resolve = assetResolver({
    fetch: async (url, init) => {
      urls.push(url);
      assert.equal(init.redirect, "error");
      return new Response("not a preview", { headers: { "content-type": "image/png", "content-length": "300000000" } });
    },
  });
  for (const bad of [
    { url: item.url + "?redirect=evil" },
    { url: item.url.replace("dev/", "dev.evil/") },
    { index: -1 },
    { kind: "html" },
  ])
    await assert.rejects(resolve({ ...item, ...bad }));
  assert.equal(urls.length, 0);
  await assert.rejects(resolve(item), /preview_limit/);
  assert.deepEqual(urls, [item.url + "/0?preview=thumb"]);
});
test("HTML and redirects never enter the thumbnail decoder", async () => {
  for (const response of [new Response("<html>"), new Response("", { status: 302 })]) {
    const resolve = assetResolver({ fetch: async () => response });
    await assert.rejects(resolve(item), /invalid_preview/);
  }
});
