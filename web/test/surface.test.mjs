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
