// launchd runs one copy from a pinned installation outside the service being replaced.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { hash } from "../platforms/core/rbac.mjs";
import { loadPlan } from "../packages/a2ui/pages.mjs";
import { ghRequest } from "../services/feedback/ai/github.mjs";
import { authorize, advance, publish } from "../services/feedback/ai/work-orders.mjs";
import { deliveryVersion, releaseStep, shipmentState } from "../services/feedback/ai/auto-release.mjs";

const read = (path) => {
  if (statSync(path).mode & 0o077) throw Error("private_config_required");
  return JSON.parse(readFileSync(path, "utf8"));
};
const runtime = read(process.argv[2]);
const c = read(runtime.config);
if (c.development.delivery !== deliveryVersion || c.development.repository !== runtime.repository)
  throw Error("wrong_target");
const run = promisify(execFile);
function trusted(id, data) {
  const current = read(runtime.config);
  authorize(current, data.actor);
  if (
    current.development.repository !== runtime.repository ||
    current.development.delivery !== deliveryVersion ||
    data.repository !== runtime.repository ||
    ![data.revision, data.merge].filter(Boolean).includes(current.development.revision)
  )
    throw Error("release_moved");
  const plan = loadPlan(c.viewStore, id);
  const {
    draft,
    title,
    plan: description,
    tests,
    tree,
    changes,
    diff,
    baseTree,
    delivery,
    repository,
    revision,
    actor,
  } = data;
  const fingerprint = hash(
    JSON.stringify({
      draft,
      title,
      plan: description,
      tests,
      tree,
      changes,
      diff,
      baseTree,
      delivery,
      repository,
      revision,
      actor,
    }),
  );
  if (
    plan.key !== fingerprint ||
    plan.scope !== "dm:" + actor.actor ||
    plan.realm !== actor.realm ||
    plan.source !== "order"
  )
    throw Error("approval_mismatch");
}
async function release(config, id, d) {
  if (!d.delivery) return publish(config, id, d);
  if (d.delivery !== deliveryVersion) throw Error("unknown_delivery");
  trusted(id, d);
  if (!d.pr) return publish(config, id, d);
  if (!Number.isSafeInteger(d.pr) || d.pr <= 0 || ![d.head, d.revision, d.tree].every((x) => /^[a-f0-9]{40}$/.test(x)))
    throw Error("invalid_commit");
  const api = (path, payload, method = "GET") =>
    ghRequest(method, "repos/" + runtime.repository + "/" + path, payload, { timeoutMs: 30000 });
  const branch = "assistant/" + id.slice(0, 24);
  const ports = {
    async inspect() {
      const pr = await api("pulls/" + d.pr);
      const main = (await api("git/ref/heads/main")).object.sha;
      if (
        pr.head.sha !== d.head ||
        pr.head.ref !== branch ||
        pr.base.ref !== "main" ||
        pr.head.repo?.full_name !== runtime.repository ||
        pr.base.repo?.full_name !== runtime.repository ||
        pr.auto_merge ||
        pr.draft ||
        pr.user.id !== runtime.submitter
      )
        return { invalid: true };
      const commit = await api("git/commits/" + d.head);
      return {
        head: pr.head.sha,
        tree: commit.tree.sha,
        parent: commit.parents.length === 1 ? commit.parents[0].sha : null,
        main,
        merged: pr.merged_at ? pr.merge_commit_sha : null,
        closed: !pr.merged_at && pr.state === "closed",
      };
    },
    async gate() {
      if (!/^[a-zA-Z0-9][\w.-]+$/.test(runtime.host) || !/^\/[\w./-]+$/.test(runtime.verifier))
        throw Error("invalid_verifier");
      const { stdout } = await run(
        "/usr/bin/ssh",
        [
          "-T",
          "-o",
          "BatchMode=yes",
          "-o",
          "StrictHostKeyChecking=yes",
          "-o",
          "ClearAllForwardings=yes",
          "-o",
          "ConnectTimeout=8",
          "-o",
          "ServerAliveInterval=15",
          "-o",
          "ServerAliveCountMax=2",
          runtime.host,
          runtime.verifier,
          String(d.pr),
          d.revision,
          d.head,
          d.tree,
        ],
        { timeout: 2400000, maxBuffer: 512000 },
      );
      const receipt = JSON.parse(stdout);
      return receipt;
    },
    async merge() {
      trusted(id, d);
      const latest = await ports.inspect();
      if (
        latest.invalid ||
        latest.main !== d.revision ||
        latest.merged ||
        latest.closed ||
        latest.tree !== d.tree ||
        latest.parent !== d.revision
      )
        throw Error("merge_changed");
      await api("pulls/" + d.pr + "/merge", { sha: d.head, merge_method: "merge" }, "PUT");
    },
    async verify(sha) {
      if (!/^[a-f0-9]{40}$/.test(sha)) return false;
      const commit = await api("git/commits/" + sha);
      return (
        commit.tree.sha === d.tree &&
        commit.parents.length === 2 &&
        commit.parents[0].sha === d.revision &&
        commit.parents[1].sha === d.head
      );
    },
    async ship(merge) {
      trusted(id, d);
      return ship(d, merge);
    },
  };
  return releaseStep(d, ports);
}
async function ship(d, merge, recover = false) {
  if (![d.revision, merge, d.tree].every((v) => /^[a-f0-9]{40}$/.test(v))) throw Error("invalid_commit");
  const { stdout } = await run(
    "/usr/bin/python3",
    [
      fileURLToPath(new URL("./assistant-ship.py", import.meta.url)),
      process.argv[2],
      d.revision,
      merge,
      d.tree,
      ...(recover ? ["--recover-only"] : []),
    ],
    { timeout: 900000 },
  );
  return JSON.parse(stdout);
}
process.umask(0o077);
await advance(c, release, true, {
  async recover(d) {
    const receipt = await ship(d, d.merge, true);
    return receipt && shipmentState(d, receipt);
  },
  async notify(d, result) {
    if (!/^[a-f0-9]{40}$/.test(d.head)) throw Error("invalid_commit");
    const ok = result.status === "verified";
    const description = ok ? "隔离测试和独立代码审查均已通过" : "本次改动未通过隔离测试或独立审查";
    await ghRequest(
      "POST",
      "repos/" + runtime.repository + "/statuses/" + d.head,
      { context: "assistant/local-verification", state: ok ? "success" : "failure", description },
      { timeoutMs: 30000 },
    );
  },
});
