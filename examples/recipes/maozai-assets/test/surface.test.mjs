// Failure modes: the gallery loses its download paths or accepts a component from an unrelated report.
import test from "node:test";
import assert from "node:assert/strict";
import * as core from "@a2ui/web_core/v1_0";
import { z } from "zod-v3";
import { pageSurface } from "../../../../plugins/feishu-replies/design.mjs";
import { pageResolver } from "../../../../plugins/feishu-replies/web.mjs";
test("Kumo receives only the selected modules from the correct A2UI catalog", async () => {
  const origin = "https://example.com";
  const resolve = pageResolver(core, z, origin, "assets");
  const files = [{ name: "中文.webp", url: "/s/example/1" }];
  const page = pageSurface(origin, "assets", ["Library"], {
    Library: { files, expires: 123 },
    Records: { private: true },
  });
  assert.equal(JSON.stringify(page).includes("private"), false);
  assert.deepEqual((await resolve(page)).Library.files, files);
  await assert.rejects(resolve(pageSurface(origin, "operations", ["Records"], { Records: { private: true } })));
});
