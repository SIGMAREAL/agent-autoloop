// Production entry points must not quietly move back into recipes or depend on a demo.
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { files, lint } from "../scripts/lint-services.ts";

test("repository services are separate from runnable examples", () => {
  assert.deepEqual(lint(), []);
});

test("an unrelated new product cannot put its deployment in examples", () => {
  for (const file of ["wrangler.jsonc", "Dockerfile", "package.json", ".slack/hooks.json"]) {
    const path = "examples/recipes/calendar/" + file;
    assert.ok(lint(new Map([[path, "{}"]])).some((error) => error.includes(path)));
  }
});

test("independent service deployment is rejected in other source trees too", () => {
  for (const path of [
    "misc/demo/package.json",
    "web/apps/test/wrangler.toml",
    "scripts/tool.service",
    "services/main.mjs",
    "services/new-api/main.ts",
  ])
    assert.ok(lint(new Map([[path, ""]])).length, path);
});

test("an example may be used by another example or by tests", () => {
  const use = 'import "../examples/recipes/calendar/run.ts";';
  assert.deepEqual(
    lint(
      new Map([
        ["tests/demo.ts", use],
        ["examples/run.ts", use],
      ]),
    ),
    [],
  );
});

test("scan real deployment files even without a code extension", (t) => {
  const base = mkdtempSync(join(tmpdir(), "service-lint-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const dir = join(base, "services", "other");
  mkdirSync(dir, { recursive: true });
  for (const name of ["Dockerfile", "Procfile", "app.service", "app.plist"]) {
    writeFileSync(join(dir, name), "node examples/recipes/old/main.mjs");
    assert.ok(lint(files(base)).some((e) => e.includes(name)));
  }
});

test("release wiring and runtime imports cannot depend on examples", () => {
  for (const [file, text] of [
    ["web/build.mjs", 'const output = "../examples/recipes/calendar/dist";'],
    ["services/foo/index.ts", 'await import("../../examples/recipes/calendar/entry.ts");'],
    ["plugins/bar/index.ts", 'join(root, "examples", "recipes", "other")'],
    [".github/workflows/publish.yml", "run: cd examples/recipes/calendar"],
    ["package.json", '{"scripts":{"start":"node examples/recipes/calendar/index.js"}}'],
  ])
    assert.ok(
      lint(new Map([[file, text]])).some((error) => error.includes(file)),
      file,
    );
});

test("service packages must have private metadata, a lockfile and tests", () => {
  const path = "services/calendar/package.json";
  const files = new Map([
    [path, '{"private":true,"scripts":{"test":"node --test"}}'],
    ["services/calendar/package-lock.json", "{}"],
  ]);
  assert.deepEqual(lint(files), []);
  files.delete("services/calendar/package-lock.json");
  assert.ok(lint(files).length);
  files.set("services/calendar/package-lock.json", "{}");
  files.set(path, '{"private":false}');
  assert.ok(lint(files).length);
});
