import { collectIncident } from "./incident-context.mjs";
import { queueOriginal } from "./report-archive.mjs";
import { mkdirSync, rmSync, lstatSync, writeFileSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { branchFor, checkout, modelCase, prepareDependencies, run } from "./bug-case.mjs";
import { preferredCase } from "./bug-node.mjs";
export { branchFor, prepareDependencies, readRun } from "./bug-case.mjs";
import { checks, failedAssertion } from "./bug-tests.mjs";
import { verifyRepository } from "./bug-repositories.mjs";
import { validateAnalysis } from "./bug-service.mjs";
import { ghRequest } from "./github.mjs";
// The sandbox CLI creates $HOME/.codex before it launches tests.
export function testEnvironment(dir, path) {
  const home = join(dirname(dir), "verifier"),
    tmp = join(dirname(dir), "tmp");
  mkdirSync(home, { mode: 0o700 });
  mkdirSync(tmp, { mode: 0o700 });
  return { HOME: home, PATH: path, CI: "1", TMPDIR: tmp };
}
export async function investigate(c, issue, related, review, api, beforePush, feedback, authorize, onUsage, planId) {
  const g = c.bugGovernance;
  const workspace = checkout(c, issue, review, authorize);
  const { dir, root, git, remote, base, branch } = workspace;
  try {
    if (review && (!planId || !authorize?.(base))) throw Error("approval_required");
    let originals;
    const incident = review
      ? undefined
      : await collectIncident(c, issue, (files) => {
          originals = files;
        });
    const {
      answer,
      tokens,
      runtime: record,
      patch,
    } = await preferredCase(c, { repo: c.repo, base, issue, related, feedback, planId, incident }, (host, config) =>
      modelCase(config, workspace, issue, related, review, feedback, host, incident),
    );
    if (!review && incident && record) {
      record.incident = incident.facts;
      if (originals) queueOriginal(c, record.evidenceId, issue.number, originals);
    }
    if (review && tokens !== null) onUsage?.(tokens);
    if (!review)
      return {
        ...validateAnalysis(
          answer,
          related.map((x) => x.number),
        ),
        base,
        tokens,
        runtime: record,
      };
    if (answer.verified !== true || git("rev-parse", "HEAD") !== base) throw Error("unverified_fix");
    if (!authorize(base)) throw Error("stale_approval");
    if (patch) {
      if (typeof patch !== "string" || patch.length > 80000) throw Error("invalid_patch");
      run(dir, "git", ["apply", "--index", "-"], { input: patch });
    }
    const runtime = patch && g.source ? prepareDependencies(dir, g.nodeBin) : { ...process.env };
    git("add", "--all");
    const paths = git("diff", "--cached", "--name-only", "-z", "--no-renames").split("\0").filter(Boolean);
    const plans = checks(paths, g.nodeBin),
      specs = plans.map((x) => x.path);
    if (
      (g.source && paths.some((p) => !p.startsWith("src/") && !p.startsWith("tests/"))) ||
      paths.some((p) => !lstatSync(join(dir, p)).isFile()) ||
      git("diff", "--cached", "--summary").includes("mode 120000") ||
      git("diff", "--cached").length > 80000
    )
      throw Error("unsupported_diff");
    git("diff", "--cached", "--check");
    // Verify the same test on both trees without executing agent-selected commands on the host.
    const env = {
      ...testEnvironment(dir, runtime.PATH),
      GOPROXY: "off",
      GOTOOLCHAIN: "local",
      CARGO_NET_OFFLINE: "true",
      PYTHONDONTWRITEBYTECODE: "1",
    };
    const test = (plan) =>
      run(
        dir,
        c.codexProgram,
        [
          "sandbox",
          "-c",
          'sandbox_mode="workspace-write"',
          "-c",
          "sandbox_workspace_write.network_access=false",
          "--",
          ...plan.command,
        ],
        { env, timeout: 120000 },
      );
    const sources = paths.filter((p) => !specs.includes(p));
    const changed = sources.map((p) => readFileSync(join(dir, p)));
    for (const p of sources) {
      if (git("ls-tree", "--name-only", base, "--", p) !== p) throw Error("new_source_needs_review");
      git("restore", "--source=" + base, "--worktree", "--", p);
    }
    let red = false;

    try {
      for (const plan of plans) test(plan);
    } catch (e) {
      red = failedAssertion(e);
    }
    if (!red) throw Error("no_failing_regression");
    sources.forEach((p, i) => writeFileSync(join(dir, p), changed[i]));
    for (const plan of plans) test(plan);
    if (git("diff", "--name-only") || git("status", "--porcelain").includes("?? ")) throw Error("unexpected_files");
    if (g.repositories) verifyRepository(c, await api.get(""));
    const current = await api.get("issues/" + issue.number);
    if (
      current.state !== "open" ||
      current.number !== issue.number ||
      current.title !== issue.title ||
      current.assignees.some((a) => a.login !== g.owner) ||
      current.labels.some((x) => x.name === "agent:needs-human") ||
      current.body !== issue.body
    )
      throw Error("changed_issue");
    if (!authorize?.(base) || git("ls-remote", "--exit-code", remote, ref).split(/\s/)[0] !== base)
      throw Error("stale_approval");
    if (!beforePush) throw Error("publish_checkpoint_required");
    git("commit", "-m", "fix: feedback regression (#" + issue.number + ")");
    const sha = git("rev-parse", "HEAD");
    const proof = { base, sha, specs, red: true, green: true };
    if (process.env.PETWINS_EVIDENCE_DIR)
      writeFileSync(
        join(process.env.PETWINS_EVIDENCE_DIR, "regression-" + issue.number + ".json"),
        JSON.stringify(proof),
      );
    await beforePush(proof);
    if (!authorize(base)) throw Error("approval_required");
    git("push", remote, "HEAD:refs/heads/" + branch);
    return await openDraft(c, issue.number, review, proof);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
export function draftBody(n, a, proof) {
  if (proof?.red !== true || proof.green !== true || !proof.specs?.length) throw Error("unverified_fix");
  return [
    "Refs #" + n,
    a.root,
    a.evidence,
    "## 回归验证",
    "相同的回归用例在基线 \u0060" +
      proof.base.slice(0, 10) +
      "\u0060 上失败，在修复版 \u0060" +
      proof.sha.slice(0, 10) +
      "\u0060 上通过。",
    proof.specs.map((s) => "- " + s).join("\n"),
    "## 排查阶段的建议和待核实项",
    a.next,
    "请人工审核、合并和决定发布。",
  ].join("\n\n");
}
export async function openDraft(c, n, a, proof) {
  return ghRequest("POST", "repos/" + c.repo + "/pulls", {
    head: branchFor(n),
    base: c.bugGovernance.base,
    draft: true,
    title: "fix: 反馈 #" + n + " 的回归修复",
    body: draftBody(n, a, proof),
  });
}
