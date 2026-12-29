// Previously a separate text mention could not reach earlier files, and results after 40 were invisible.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { AssetTools } from "../assets.mjs";
import { AssetHistory } from "../asset-history.mjs";
import { assetView } from "../asset-view.mjs";
import { renderA2ui } from "../../../../../plugins/feishu-replies/ui.mjs";
const chat = "oc_this";
const hash = (v) => createHash("sha256").update(v).digest("hex");
const anchor = {
  message_id: "om_query",
  chat_id: chat,
  chat_type: "group",
  sender: { id: "ou_sender", sender_type: "user" },
  create_time: "1798381170689",
  msg_type: "text",
  body: { content: '{"text":"请存这三个视频"}' },
};
const file = (n) => ({
  ...anchor,
  message_id: "om_" + n,
  create_time: String(Number(anchor.create_time) - 23500000 + n),
  msg_type: "file",
  body: { content: JSON.stringify({ file_name: n + ".mp4", file_key: "file_" + n }) },
});
const id = "1".repeat(64);
const inbox = {
  get: () => ({
    envelope: { source: { messageId: anchor.message_id, conversationId: hash(chat), createdAt: anchor.create_time } },
  }),
};
test("find all three old files by authenticated sender across pages, never by model-provided paths or another chat", async () => {
  const rows = [
    file(1),
    { ...file(2), sender: { ...anchor.sender, id: "ou_other" } },
    { ...file(3), deleted: true },
    { ...file(4), chat_id: "oc_else" },
    file(5),
    file(6),
  ];
  const writes = [];
  const history = new AssetHistory(inbox, () => [id], {
    get: async () => anchor,
    list: async (_, q) =>
      q.page_token ? { items: rows.slice(2) } : { items: rows.slice(0, 2), has_more: true, page_token: "next" },
    download: async (m) => Buffer.from(m.message_id),
  });
  const assets = {
    put: async (path, buf) => {
      writes.push([path, String(buf)]);
      return { path };
    },
  };
  const found = await history.find({ deliveryId: id });
  assert.deepEqual(found.items.map((i) => i.name).sort(), ["1.mp4", "5.mp4", "6.mp4"]);
  assert.ok(!JSON.stringify(found).includes("file_"));
  const refs = found.items.map((i) => i.ref);
  await assert.rejects(history.save({ deliveryId: id, refs: [refs[0], "forged"], folder: "team" }, assets));
  await assert.rejects(history.save({ deliveryId: "2".repeat(64), refs, folder: "team" }, assets));
  assert.equal(writes.length, 0);
  const result = await history.save({ deliveryId: id, refs, folder: "team" }, assets);
  assert.deepEqual(writes.sort(), [
    ["team/1.mp4", "om_1"],
    ["team/5.mp4", "om_5"],
    ["team/6.mp4", "om_6"],
  ]);
  assert.equal(result.saved.length, 3);
});
test("all categories are counted even when individual results are paged, buttons only navigate to real share origins", async () => {
  const list = Array.from({ length: 43 }, (_, i) => ({ path: (i < 40 ? "a" : "b") + "/" + i + ".mp4", size: 10 }));
  const tools = new AssetTools(inbox, { list: async () => list }, () => [id]);
  const summary = JSON.parse((await tools.search({ query: "", offset: 0 })).content[0].text);
  assert.deepEqual(summary.categories, [
    { name: "a", count: 40 },
    { name: "b", count: 3 },
  ]);
  const grant = {
    url: "https://maozai-assets-api.zhuyuxiang2xpi.workers.dev/s/" + "a".repeat(43),
    expires: Date.now() + 86400000,
  };
  const card = await renderA2ui(assetView(list.slice(-3), grant, true));
  assert.equal(card.body.elements.filter((e) => e.tag === "button").length, 4);
  assert.ok(JSON.stringify(card).includes("42.mp4"));
  await assert.rejects(async () =>
    renderA2ui(assetView(list, { ...grant, url: grant.url.replace("workers.dev", "workers.dev.evil.test") })),
  );
});

test("different files can progress while a download is pending, errors stay attached to the correct file", async () => {
  let entered = 0;
  const history = new AssetHistory(inbox, () => [id], {
    get: async () => ({ ...anchor, chat_type: undefined }),
    list: async () => ({ items: [file(1), file(2)] }),
    download: async (f) => {
      ++entered;
      if (f.message_id === "om_1") {
        await new Promise((r) => setImmediate(r));
        assert.equal(entered, 2);
        return Buffer.from("one");
      }
      throw Error("failed");
    },
  });
  const found = await history.find({ deliveryId: id });
  const r = await history.save(
    { deliveryId: id, folder: "in", refs: found.items.map((i) => i.ref) },
    { put: async (path) => ({ path }) },
  );
  assert.deepEqual(r.saved, [{ path: "in/1.mp4" }]);
  assert.equal(r.failed[0].name, "2.mp4");
});

test("a slow download and a transient upload each retry only the failed stage without replaying a saved sibling", async () => {
  const downloads = [],
    writes = [];
  const history = new AssetHistory(inbox, () => [id], {
    get: async () => anchor,
    list: async () => ({ items: [file(1), file(2)] }),
    download: async (f) => {
      downloads.push(f.name);
      if (downloads.length === 1)
        throw Object.assign(Error("private CLI arguments"), { killed: true, signal: "SIGTERM" });
      return Buffer.from(f.name);
    },
  });
  const found = await history.find({ deliveryId: id });
  const r = await history.save(
    { deliveryId: id, folder: "dest", refs: found.items.map((i) => i.ref) },
    {
      put: async (path, b) => {
        writes.push(path);
        if (path === "dest/1.mp4" && writes.filter((p) => p === path).length === 1)
          throw Object.assign(Error("asset_http_503"), { status: 503 });
        return { path, sha256: hash(b), size: b.length };
      },
    },
  );
  assert.deepEqual(r.failed, []);
  assert.equal(r.saved.length, 2);
  assert.deepEqual(downloads.sort(), ["1.mp4", "1.mp4", "2.mp4"]);
  assert.deepEqual(writes.sort(), ["dest/1.mp4", "dest/1.mp4", "dest/2.mp4"]);
});
test("exhausted timeouts, access denials and conflicts stay distinct without exposing CLI details", async () => {
  const attempts = [0, 0, 0, 0];
  const history = new AssetHistory(inbox, () => [id], {
    get: async () => anchor,
    list: async () => ({ items: [1, 2, 3, 4].map(file) }),
    download: async (f) => {
      const n = parseInt(f.name);
      attempts[n - 1]++;
      if (n === 1) throw Object.assign(Error("secret"), { code: "ETIMEDOUT" });
      if (n === 2) throw Object.assign(Error("secret"), { stderr: "Forbidden (403) secret" });
      return Buffer.from(f.name);
    },
  });
  const found = await history.find({ deliveryId: id });
  const r = await history.save(
    { deliveryId: id, folder: "dest", refs: found.items.map((i) => i.ref) },
    {
      put: async (path) => {
        if (path === "dest/3.mp4") throw Error("asset_path_exists");
        throw new DOMException("secret", "TimeoutError");
      },
    },
  );
  assert.deepEqual(attempts, [2, 1, 1, 1]);
  assert.deepEqual(
    r.failed.map((f) => f.error),
    ["asset_download_timeout", "asset_download_forbidden", "asset_path_exists", "asset_upload_timeout"],
  );
  assert.deepEqual(r.saved, []);
});

test("an earlier screenshot can be viewed without saving; other deliveries, files and recalled images cannot", async () => {
  const image = { ...file(7), msg_type: "image", body: { content: JSON.stringify({ image_key: "img_this" }) } };
  const bytes = Buffer.from("89504e470d0a1a0a0011", "hex");
  let count = 0;
  const h = new AssetHistory(inbox, () => [id], {
    get: async (mid) => (mid === anchor.message_id ? anchor : image),
    list: async () => ({ items: [image, file(8)] }),
    download: async () => {
      count++;
      return bytes;
    },
  });
  const { items } = await h.find({ deliveryId: id });
  const args = { deliveryId: id, ref: items[0].ref };
  assert.equal(items[0].kind, "image");
  assert.equal((await h.readImage(args)).content[0].data, bytes.toString("base64"));
  await assert.rejects(h.readImage({ ...args, deliveryId: "2".repeat(64) }));
  await assert.rejects(h.readImage({ ...args, ref: items[1].ref }));
  image.deleted = true;
  await assert.rejects(h.readImage(args));
  assert.equal(count, 1);
});
