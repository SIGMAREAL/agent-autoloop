// Route only the isolated model turn. The leader owns claims, verification, publishing and all receipts.
import { spawnSync } from "node:child_process";
import { readFileSync, lstatSync, rmSync, writeSync } from "node:fs";
import { join, basename, resolve } from "node:path";
import { homedir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { command } from "./bridge.mjs";
import { repoConfig } from "./bug-repositories.mjs";
import { mayRepair, ownerReviewer } from "./bug-review.mjs";
import { checkout, modelCase } from "./bug-case.mjs";
import { digest } from "./governance.mjs";
import { jobFile } from "../../../platforms/core/rbac.mjs";
import { bindConfig } from "../../../platforms/core/policy.mjs";

export function chooseNode(host, remote, local) {
  if (host === "book") {
    const value = remote();
    if (value !== null) return value;
    console.error("Bug mini unavailable before execution, using Book");
  }
  return local(host);
}
export function approvedTask(task, plan) {
  if (!task.planId) return null;
  if (
    !mayRepair(plan) ||
    !plan.claimed ||
    plan.result ||
    plan.repo !== task.repo ||
    plan.number !== task.number ||
    plan.revision !== task.revision ||
    plan.analysis.base !== task.base
  )
    throw Error("approval_required");
  return plan.analysis;
}
function config(path) {
  const s = lstatSync(path);
  if (!s.isFile() || s.uid !== process.getuid() || s.mode & 0o077) throw Error("private_runner_required");
  return JSON.parse(readFileSync(path, "utf8"));
}
function localModel(c, runner) {
  const peer = config(runner.model);
  if (peer.proxy) Object.assign(process.env, { HTTPS_PROXY: peer.proxy, HTTP_PROXY: peer.proxy });
  return { ...c, codexProgram: peer.codexProgram };
}
const version = basename(resolve(import.meta.dirname, "../../.."));
export function preferredCase(c, task, local) {
  const file = c.bugGovernance.runner;
  if (!file) return local("local", c);
  const runner = config(file);
  if (!["mini", "book"].includes(runner.host)) throw Error("unknown_runner");
  return chooseNode(
    runner.host,
    () => {
      const args = command(runner.preferred);
      const result = spawnSync("/usr/bin/ssh", args, {
        input: JSON.stringify({ ...task, version }),
        timeout: 1300000,
        encoding: "utf8",
        maxBuffer: 1024 * 1024,
      });
      if (result.error) throw Error("peer_transport_failed");
      if (
        result.status === 255 &&
        !result.stdout &&
        /ssh: connect to host .*: (Operation timed out|Connection refused|No route to host|Network is unreachable)/i.test(
          result.stderr,
        )
      )
        return null;
      if (result.stdout.trim() === "unavailable") return null;
      if (result.status !== 0 || !result.stdout.startsWith("started\n")) {
        console.error("Bug peer failed", result.status, result.stderr.match(/case_error:\w+/)?.[0] || "connection");
        throw Error("peer_attempt_unconfirmed");
      }
      const value = JSON.parse(result.stdout.slice(8));
      if (value.runtime?.host !== "mini" || value.base !== task.base || !!value.patch !== !!task.planId)
        throw Error("peer_result_mismatch");
      return value;
    },
    (host) => local(host, localModel(c, runner)),
  );
}
function approval(c, task) {
  if (!task.planId) return null;
  const db = new DatabaseSync(join(c.stateDir, "feedback.sqlite"), { readOnly: true });
  try {
    const row = db.prepare("SELECT * FROM bug_plans WHERE id=?").get(task.planId);
    const g = c.bugGovernance;
    if (
      !row ||
      digest([row.repo, row.number, row.owner, row.content]) !== task.planId ||
      ownerReviewer(c).identity(g.ownerOpenId) !== row.owner
    )
      throw Error("approval_required");
    const p = { ...row, ...JSON.parse(row.content) };
    if (p.branch !== g.base || p.repositoryId !== g.repositories[c.repo].id) throw Error("approval_required");
    return approvedTask(task, p);
  } finally {
    db.close();
  }
}
async function serve() {
  process.umask(0o077);
  const runner = config(join(homedir(), ".config/autoloop-fleet/bug-runner.json"));
  if (runner.host !== "mini") throw Error("wrong_peer");
  const task = JSON.parse(readFileSync(0, "utf8"));
  if (task.version !== version) return writeSync(1, "unavailable");
  jobFile(runner.config, "bugs", "bugs");
  const c = repoConfig(bindConfig(config(runner.config)), task.repo);
  const { issue, related, feedback, base } = task;
  if (
    !Number.isSafeInteger(issue?.number) ||
    issue.number < 1 ||
    !Array.isArray(related) ||
    !/^[\da-f]{40}$/.test(base)
  )
    throw Error("invalid_task");
  const bound = { ...task, number: issue.number, revision: digest([issue.title, issue.body]) };
  let review;
  try {
    review = approval(c, bound);
  } catch {
    return writeSync(1, "unavailable");
  }
  const actor = localModel(c, runner);
  const workspace = checkout(c, issue, review, (sha) => base === sha);
  try {
    if (workspace.base !== base) throw Error("stale_base");
    writeSync(1, "started\n");
    const result = await modelCase(
      actor,
      workspace,
      issue,
      related,
      review,
      feedback,
      "mini",
      review ? undefined : task.incident,
    );
    if (review) {
      if (!result.answer?.verified || workspace.git("rev-parse", "HEAD") !== base) throw Error("unverified_fix");
      workspace.git("add", "--all");
      result.patch = workspace.git("diff", "--cached", "--no-ext-diff", "--no-textconv", "--no-renames") + "\n";
      if (result.patch.length > 80000) throw Error("invalid_patch");
    }
    process.stdout.write(JSON.stringify({ ...result, base }));
  } finally {
    rmSync(workspace.root, { recursive: true, force: true });
  }
}
if (import.meta.main) {
  try {
    await serve();
  } catch (e) {
    console.error("case_error:" + String(e.stage || e.code || "invalid").replace(/\W/g, "_"));
    process.exitCode = 1;
  }
}
