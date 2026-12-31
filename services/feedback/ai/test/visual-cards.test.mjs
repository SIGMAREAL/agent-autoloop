// Lost thumbnails must not hide downloads. An artifact must not trigger arbitrary fetches or misstate a metric.
import test from "node:test";
import assert from "node:assert/strict";
import { assetView } from "../asset-view.mjs";
import { renderA2ui, reportView } from "../../../../platforms/feishu/ui.mjs";
import { reportBlocks } from "../view-link.mjs";
const grant = {
  url: "https://maozai-assets-api.zhuyuxiang2xpi.workers.dev/s/" + "x".repeat(43),
  expires: Date.now() + 60000,
};
const files = (n) => Array.from({ length: n }, (_, i) => ({ path: "Logo/" + i + ".png", size: 3200 }));
const elements = async (view, media) => (await renderA2ui(view, { media })).body.elements;
test("one picture opens large, two or three share a row, galleries stop at nine without losing the folder", async () => {
  for (const [n, mode] of [
    [1, null],
    [2, "bisect"],
    [3, "trisect"],
    [4, "bisect"],
    [5, "trisect"],
    [6, "trisect"],
    [7, "trisect"],
    [8, "trisect"],
    [9, "trisect"],
    [18, "trisect"],
  ]) {
    const seen = [];
    const all = await elements(assetView(files(n), grant), async (item) => {
      seen.push(item.index);
      return { key: "img_" + item.index };
    });
    assert.equal(seen.length, Math.min(n, 9));
    const img = all.find((e) => e.tag === "img" || e.tag === "img_combination");
    if (n === 1) assert.equal(img.preview, true);
    else {
      assert.equal(img.combination_mode, mode);
      assert.deepEqual(
        img.img_list.map((i) => i.img_key),
        files(Math.min(n, 9)).map((_, i) => "img_" + i),
      );
    }
    const links = all.filter((e) => e.tag === "button");
    assert.equal(links.at(-1).behaviors[0].default_url, grant.url);
    if (n <= 9) assert.equal(links.length, n + 1);
  }
});
test("mixed resources preserve indices, video duration and filenames even on a failed preview", async () => {
  const all = await elements(
    assetView([{ path: "a.pdf", size: 1 }, { path: "b.mov", size: 2 }, ...files(1)], grant, true),
    async (item) => {
      if (item.index === 2) throw Error("timeout");
      assert.equal(item.index, 1);
      return { key: "img_clip", duration: 75 };
    },
  );
  assert.equal(all.find((e) => e.tag === "img").img_key, "img_clip");
  assert.match(JSON.stringify(all), /1:15/);
  assert.match(JSON.stringify(all), /📄.*a.pdf/);
  assert.equal(all.filter((e) => e.tag === "button").length, 4);
});
test("only the exact signed folder can supply image previews", async () => {
  let hits = 0;
  const view = assetView(files(2), grant);
  view.messages[0].createSurface.dataModel.Gallery.url = grant.url + "/../other";
  await assert.rejects(
    elements(view, async () => {
      hits++;
    }),
  );
  assert.equal(hits, 0);
});
test("AI-selected blocks use the requested metric in order, with no fabricated zero days", async () => {
  const plan = { blocks: ["Trend", "MetricStrip"], metric: "registrations", chart: "bar" };
  const stats = {
    totals: { registrations: 9, newUsers: 3 },
    daily: [
      { date: "2026-12-01", registrations: 4 },
      { date: "2026-12-02", registrations: 5 },
    ],
  };
  const all = await elements(reportView("一周", "摘要", undefined, reportBlocks(plan, stats)));
  assert.deepEqual(
    all.map((e) => e.tag),
    ["chart", "column_set", "div"],
  );
  assert.equal(all[0].chart_spec.type, "bar");
  assert.deepEqual(
    all[0].chart_spec.data.values.map((x) => x.value),
    [4, 5],
  );
  stats.daily[0].registrations = undefined;
  assert.equal(
    reportBlocks(plan, stats).some((b) => b.component === "Trend"),
    false,
  );
});
test("list-only sharing never uploads previews, even on a save receipt", async () => {
  const items = await elements(assetView(files(2), grant, true, "list"), async () => assert.fail("preview requested"));
  assert.equal(items.filter((e) => e.tag === "button").length, 3);
});
test("a school with multiple invitation codes is never ranked from non-deduplicated counts", () => {
  const plan = { blocks: ["Ranking"], group: "school", metric: "signups" };
  const stats = {
    totals: { signups: 6 },
    invitations: [
      { label: "南校", found: true, signups: 2 },
      { label: "北校", found: true, signups: 4 },
    ],
  };
  assert.deepEqual(
    reportBlocks(plan, stats)[0].payload.values.map((r) => r.value),
    [4, 2],
  );
  stats.invitations[0].label = "北校";
  assert.deepEqual(reportBlocks(plan, stats), []);
});
test("a long detail card keeps its table and omits optional decorations near the card limit", async () => {
  const text = "明".repeat(9750);
  const view = reportView("数据", text, undefined, [
    {
      component: "Trend",
      payload: {
        type: "line",
        label: "注册",
        values: Array.from({ length: 31 }, (_, n) => ({ label: String(n + 1), value: n })),
      },
    },
  ]);
  const result = await elements(view);
  assert.equal(result.length, 1);
  assert.equal(result[0].text.content, text);
});
test("unknown invitations have no counts, a known unused code still has zero counts", () => {
  const plan = { blocks: ["MetricStrip"], metric: "signups" };
  const totals = { signups: 0, accounts: 0, uses: 0 };
  const blocks = (found) => reportBlocks(plan, { totals, invitations: [{ found }] });
  assert.deepEqual(blocks(false), []);
  assert.deepEqual(
    blocks(true)[0].payload.items.map((item) => item.value),
    [0, 0, 0],
  );
});
