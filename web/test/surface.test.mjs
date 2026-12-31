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
