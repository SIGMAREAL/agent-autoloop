// A returning host can miss the deployed commit when main advances while it sleeps.
// Never offer a stale seal, an unrelated commit, or an old candidate after switching.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, mkdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { atomic, build, fingerprint, offer, verified } from "../../../../scripts/fleet/release.mjs";
test("catch-up stages the exact deployed ancestor without publishing it as the main candidate", (t) => {
  // The nested publisher launches its own node --test in the fixture.
  const context = process.env.NODE_TEST_CONTEXT;
  delete process.env.NODE_TEST_CONTEXT;
  t.after(() => {
    if (context !== undefined) process.env.NODE_TEST_CONTEXT = context;
  });
  const base = mkdtempSync(join(tmpdir(), "release-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const repo = join(base, "repo");
  mkdirSync(repo);
  mkdirSync(join(base, "versions"));
  const git = (...args) =>
    execFileSync(
      "git",
      ["-c", "user.name=Test", "-c", "user.email=test@example.org", "-c", "commit.gpgsign=false", ...args],
      { cwd: repo, encoding: "utf8" },
    ).trim();
  git("init", "-q", "-b", "main");
  const scripts = Object.fromEntries(
    ["feedback:install", "lint", "format:check", "typecheck", "test:feedback"].map((k) => [k, "node --version"]),
  );
  writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "fixture", version: "1.0.0", scripts }));
  writeFileSync(
    join(repo, "package-lock.json"),
    JSON.stringify({ lockfileVersion: 3, packages: { "": { name: "fixture", version: "1.0.0" } } }),
  );
  mkdirSync(join(repo, "tests"));
  writeFileSync(
    join(repo, "tests", "smoke.test.ts"),
    "import {writeFileSync} from 'node:fs';writeFileSync('smoke-ok','ok');",
  );
  git("add", "package.json", "package-lock.json", "tests");
  function commit(name) {
    writeFileSync(join(repo, "file"), name);
    git("add", "file");
    git("commit", "-qm", name);
    return git("rev-parse", "HEAD");
  }
  const old = commit("old"),
    deployed = commit("deployed"),
    latest = commit("latest");
  git("remote", "add", "origin", repo);
  const file = (name) => join(base, name + ".json");
  const seal = (id) => {
    const cwd = join(base, "versions", id);
    git("worktree", "add", "--detach", "-q", cwd, id);
    atomic(cwd + ".json", { id, node: process.version, hash: fingerprint(cwd) });
  };
  assert.equal(existsSync(join(base, "versions", deployed)), false);
  seal(latest);
  atomic(file("running"), old);
  atomic(file("target"), deployed);
  build(base);
  assert.equal(readFileSync(join(base, "versions", deployed, "smoke-ok"), "utf8"), "ok");
  assert.equal(verified(base, deployed), join(base, "versions", deployed));
  assert.equal(JSON.parse(readFileSync(file("ready"))), latest);
  const proof = JSON.parse(readFileSync(file("publication")));
  assert.equal(offer(old, latest, proof), latest);
  assert.equal(offer(deployed, latest, proof), deployed);
  assert.equal(offer(old, latest, proof, proof.at + 901000), old);
  atomic(file("running"), deployed);
  build(base);
  assert.equal(offer(deployed, latest, JSON.parse(readFileSync(file("publication")))), latest);
  atomic(file("running"), latest);
  build(base);
  assert.equal(offer(latest, old, JSON.parse(readFileSync(file("publication")))), latest);
  git("switch", "-qc", "untrusted");
  const untrusted = commit("unpublished");
  git("switch", "-q", "main");
  atomic(file("target"), untrusted);
  assert.throws(() => build(base));
  assert.equal(existsSync(join(base, "versions", untrusted)), false);
});
