// Only the configured main ref can publish. No workflow, registry or mutable branch is used at runtime.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, renameSync, existsSync, symlinkSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
export function atomic(file, value) {
  const tmp = file + "." + process.pid;
  writeFileSync(tmp, JSON.stringify(value), { mode: 0o600, flush: true });
  renameSync(tmp, file);
}
export function link(path, to) {
  const tmp = path + "." + process.pid;
  rmSync(tmp, { force: true });
  symlinkSync(to, tmp);
  renameSync(tmp, path);
}
export function revision(base, id) {
  if (!/^[0-9a-f]{40}$/.test(id)) throw Error("invalid_release");
  return join(base, "versions", id);
}
function git(cwd, ...args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", timeout: 90000, maxBuffer: 32 * 1024 * 1024 }).trim();
}
export function fingerprint(cwd) {
  const hash = createHash("sha256");
  for (const path of git(cwd, "ls-files", "-z").split("\0").filter(Boolean)) {
    hash.update(path + "\0").update(
      createHash("sha256")
        .update(readFileSync(join(cwd, path)))
        .digest(),
    );
  }
  return hash.digest("hex");
}
export function verified(base, id) {
  const cwd = revision(base, id);
  const seal = JSON.parse(readFileSync(cwd + ".json", "utf8"));
  if (
    seal.id !== id ||
    seal.node !== process.version ||
    git(cwd, "rev-parse", "HEAD") !== id ||
    fingerprint(cwd) !== seal.hash
  )
    throw Error("bad_release");
  return cwd;
}
export function build(base, ref = "refs/remotes/origin/main") {
  const repo = join(base, "repo");
  if (ref === "refs/remotes/origin/main")
    git(repo, "fetch", "--no-tags", "origin", "refs/heads/main:refs/remotes/origin/main");
  const id = git(repo, "rev-parse", ref);
  const cwd = revision(base, id);
  if (!existsSync(cwd + ".json")) {
    if (!existsSync(cwd)) git(repo, "worktree", "add", "--detach", cwd, id);
    if (git(cwd, "rev-parse", "HEAD") !== id || git(cwd, "status", "--porcelain", "-uno")) throw Error("dirty_release");
    const run = (program, args) =>
      execFileSync(program, args, {
        cwd,
        stdio: "inherit",
        timeout: 1000 * 60 * 20,
        env: {
          ...process.env,
          CI: "true",
          npm_config_audit: "false",
          npm_config_fund: "false",
          npm_config_prefer_offline: "true",
        },
      });
    run("npm", ["ci", "--ignore-scripts"]);
    for (const name of ["feedback:install", "lint", "format:check", "typecheck"]) run("npm", ["run", name]);
    run(process.execPath, [
      "--disable-warning=ExperimentalWarning",
      "--test",
      "--test-concurrency=3",
      "tests/!(simulation).test.ts",
    ]);
    run("npm", ["run", "test:feedback"]);
    if (git(cwd, "status", "--porcelain", "-uno")) throw Error("mutated_release");
    atomic(cwd + ".json", { id, node: process.version, hash: fingerprint(cwd), at: Date.now() });
  }
  if (ref === "refs/remotes/origin/main" && git(repo, "ls-remote", "origin", "refs/heads/main").split(/\s/)[0] !== id)
    throw Error("main_changed");
  verified(base, id);
  atomic(join(base, "ready.json"), id);
}
if (import.meta.main) {
  process.umask(0o077);
  build(process.argv[2], process.argv[3]);
}
