// The assistant must edit only the requesting owner's private draft, never live files or another person's patch.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { develop } from "../development.mjs";

test("edits are isolated, conflict checked and exportable without a shell", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "dev-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const source = join(dir, "source"),
    drafts = join(dir, "drafts");
  mkdirSync(source);
  const git = (...args) => execFileSync("git", args, { cwd: source });
  git("init", "-q");
  writeFileSync(join(source, "demo.mjs"), "export const a=1;\n");
  git("add", "demo.mjs");
  git("-c", "user.email=test@invalid", "-c", "user.name=Test", "commit", "-qm", "base");
  const revision = git("rev-parse", "HEAD").toString().trim();
  const owner = "a".repeat(64),
    realm = "b".repeat(64),
    file = join(dir, "access");
  const p = {
    owner: [realm + ":" + owner],
    roles: {},
    routes: { dm: { realm, platform: "feishu", direct: true, allow: ["develop"] } },
  };
  writeFileSync(file, JSON.stringify(p), { mode: 0o600 });
  const actor = { actor: owner, conversation: owner, realm, platform: "feishu", route: "dm" };
  const c = { access: { file, direct: true }, development: { source, drafts, revision } };
  const event = { actor, id: "c".repeat(64), message: { text: "请给助手改个功能" } };
  const run = (args, events = [event]) => develop(c, events, args);
  assert.throws(() => run({ action: "start" }, [event, event]));
  const { draft } = run({ action: "start" });
  assert.equal(run({ action: "start" }).draft, draft);
  const { sha } = run({ action: "read", draft, path: "demo.mjs" });
  const edit = { action: "write", draft, path: "demo.mjs", sha, text: "export const a=2;\n" };
  run(edit);
  assert.equal(run(edit).unchanged, true);
  assert.throws(() => run({ ...edit, text: "wrong" }), /conflict/);
  assert.equal(readFileSync(join(source, "demo.mjs"), "utf8"), "export const a=1;\n");
  for (const path of ["../escape", "/etc/passwd", ".git/config", "a/.gitignore", "--help", "a\\x"])
    assert.throws(() => run({ ...edit, path }), /path/);
  run({ action: "write", draft, path: "new.ts", sha: "new", text: "const value:number=1;\n" });
  assert.match(run({ action: "check", draft }).diff, /\+export const a=2/);
  assert.throws(() =>
    run({ action: "read", draft, path: "demo.mjs" }, [{ ...event, actor: { ...actor, actor: "d".repeat(64) } }]),
  );
  p.routes.dm.disabled = ["develop"];
  writeFileSync(file, JSON.stringify(p));
  assert.throws(() => run({ action: "check", draft }), /access_denied/);
});
