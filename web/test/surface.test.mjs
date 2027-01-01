// Failure modes: the gallery loses its download paths or accepts a component from an unrelated report.
import test from "node:test";
import assert from "node:assert/strict";
import { pageSurface, pageResolver } from "@maozai/a2ui";
test("Kumo receives only the selected modules from the correct A2UI catalog", async () => {
  const origin = "https://example.com";
  const resolve = pageResolver(origin, "assets");
  const files = [{ name: "中文.webp", url: "/s/example/1" }];
  const page = pageSurface(origin, "assets", ["Library"], {
    Library: { files, expires: 123 },
    Records: { private: true },
  });
  assert.equal(JSON.stringify(page).includes("private"), false);
  assert.deepEqual((await resolve(page)).Library.files, files);
  await assert.rejects(resolve(pageSurface(origin, "operations", ["Records"], { Records: { private: true } })));
});
test("management modules resolve only through the Form catalog", async () => {
  const host = "https://example.com";
  const spec = pageSurface(host, "controls", ["Notice", "AccessMatrix"], {
    Notice: { status: "idle" },
    AccessMatrix: { groups: [] },
  });
  const b = await pageResolver(host, "controls")(spec);
  assert.equal(b.Notice.status, "idle");
  await assert.rejects(pageResolver(host, "operations")(spec));
});
test("ragged groups and duplicate coordinates never overwrite data in a pivot", async () => {
  const { planTable } = await import("@maozai/a2ui");
  const rows = [
    ["A", "x", "1"],
    ["A", "x", "2"],
    ["B", "y", "3"],
  ];
  const plan = planTable({ headers: ["地区", "门店", "件数"], rows });
  assert.deepEqual(plan.rows, rows);
  assert.equal(plan.columns[2].numeric, true);
});
test("interleaved records retain their original order and position within a category", async () => {
  const { planTable } = await import("@maozai/a2ui");
  const rows = ["A", "A", "B", "A"].map((key, i) => [key, String(i), "a", "b", "c", "d"]);
  const plan = planTable({ headers: ["渠道", "编号", "状态", "来源", "检查", "说明"], rows });
  assert.deepEqual(
    plan.records.map((r) => [r.index, r.count]),
    [
      [1, 3],
      [2, 3],
      [1, 1],
      [3, 3],
    ],
  );
  assert.deepEqual(
    plan.records.map((r) => r.row),
    rows,
  );
});

test("a report highlights only a single declared total and never sums channels", async () => {
  const { reportSummary } = await import("../packages/templates/components/summary.mjs");
  const table = {
    type: "Text",
    text: "| 渠道 | 注册 | 成功 |\n|---|---|---|\n| 官网 | 11 | 9 |\n| 商店 | 4 | 2 |\n| 合计 | 13 | 10 |",
  };
  const summary = (...children) => reportSummary({ type: "Column", children });
  assert.deepEqual(summary(table), [
    { label: "注册", value: "13" },
    { label: "成功", value: "10" },
  ]);
  assert.equal(summary(table, table), undefined);
  assert.equal(summary(table, { type: "MetricStrip" }), undefined);
  assert.equal(summary({ ...table, text: table.text.replace("合计", "其他") }), undefined);
});

test("the library resolves all examples without a session and renders the production report components", async () => {
  const { buildSync } = await import("esbuild");
  const { outputFiles } = buildSync({
    stdin: {
      resolveDir: import.meta.dirname,
      loader: "jsx",
      contents: `
 import {library} from "../packages/templates/components/library.jsx";
 import {renderToStaticMarkup} from "react-dom/server.edge";
 export default renderToStaticMarkup(await library());
 `,
    },
    jsx: "automatic",
    platform: "node",
    minify: true,
    format: "esm",
    bundle: true,
    write: false,
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const { default: html } = await import(
    "data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64")
  ).catch((e) => {
    throw new Error(e.message);
  });
  assert.match(html, /数据明细/);
  assert.match(html, /注册到创建成功/);
  assert.match(html, /筛选表格/);
  assert.doesNotMatch(html, /\/v\/[a-f0-9]{64}|\/s\/[a-zA-Z0-9_-]{43}/);
});

test("chart values preserve absent and mixed units without assigning the first unit to the series", async () => {
  const { chartUnit, measureText } = await import("../packages/templates/components/summary.mjs");
  assert.equal(measureText(12, chartUnit([{ value: 12 }])), "12");
  assert.equal(measureText(0, chartUnit([{ value: 0, unit: "人" }])), "0 人");
  assert.equal(
    chartUnit([
      { value: 3, unit: "人" },
      { value: 4, unit: "次" },
    ]),
    null,
  );
});
