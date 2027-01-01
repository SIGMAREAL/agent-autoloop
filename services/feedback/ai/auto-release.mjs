// Only an explicit approval of this process version can progress past a pull request.
export const deliveryVersion = "verified-release-v1";
export function allowedChange(path) {
  if (typeof path !== "string" || !path.split("/").every((p) => /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(p))) return false;
  if (/^web\/packages\/templates\/(messages|reports)\/[\w./-]+\.jsx$/.test(path)) return true;
  if (/^services\/feedback\/ai\/test\/[\w-]+\.test\.mjs$/.test(path)) return true;
  if (/^services\/feedback\/ai\/[\w-]+\.md$/.test(path)) return true;
  return /^services\/feedback\/ai\/(workspace|operations-view|activity|invitation-stats|school-labels|new-user-drag|sheet-import|asset-view|media|view-link|bug-question|bug-status|bug-signals|bug-failure-trail)\.mjs$/.test(
    path,
  );
}
const approved = (r, j) =>
  r?.result === "passed" &&
  r.review === true &&
  r.tests === true &&
  r.head === j.head &&
  r.tree === j.tree &&
  r.revision === j.revision;
const same = (p, j) => p.head === j.head && p.tree === j.tree && p.parent === j.revision && !p.invalid;
export async function releaseStep(job, ports) {
  const changed = { status: "changed" };
  if (!job.changes.every((x) => x.mode === "100644" && x.type === "blob" && allowedChange(x.path))) return changed;
  const p = await ports.inspect();
  if (p.closed) return { status: "closed" };
  if (!same(p, job)) return changed;
  if (job.status === "review") {
    if (p.merged || p.main !== job.revision) return changed;
    const checks = await ports.gate();
    return { status: approved(checks, job) ? "verified" : "rejected", checks };
  }
  if (!approved(job.checks, job)) return changed;
  if (job.status === "verified") {
    if (!p.merged) {
      if (p.main !== job.revision) return changed;
      try {
        await ports.merge();
      } catch (error) {
        const now = await ports.inspect();
        if (!now.merged) throw error;
      }
    }
    const current = await ports.inspect();
    if (!current.merged) throw Error("pending_merge");
    if (!same(current, job) || current.main !== current.merged || !(await ports.verify(current.merged))) return changed;
    return { status: "shipping", merge: current.merged };
  }
  if (
    job.status !== "shipping" ||
    !p.merged ||
    p.merged !== job.merge ||
    p.main !== job.merge ||
    !(await ports.verify(job.merge))
  )
    return changed;
  const shipment = await ports.ship(job.merge);
  return shipmentState(job, shipment);
}
export function shipmentState(job, shipment) {
  let status = "incident";
  if (shipment?.healthy === true) {
    if (shipment.result === "live" && shipment.revision === job.merge) status = "live";
    if (shipment.result === "rolled_back" && shipment.revision === job.revision) status = "rolled_back";
  }
  return { status, shipment };
}
