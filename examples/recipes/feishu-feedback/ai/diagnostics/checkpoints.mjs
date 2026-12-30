// Compare a captured checkpoint with the coordinator from the same release. Missing acknowledgements
// are observations at one boundary. Their absence cannot distinguish non-delivery from loss at source.
const flags = ["nativePrepared", "desktopPrepared", "boxPrepared", "runtimeCaptured"];
async function compare(c, driver) {
  if (!flags.every((k) => typeof c[k] === "boolean") || typeof c.timeout !== "boolean") return false;
  const active = [];
  if (c.phase === "await_ack") {
    if (!c.nativePrepared || typeof c.failed !== "boolean" || c.progressReady !== true) return false;
    if (!c.desktopPrepared) active.push("desktop");
    if (!c.boxPrepared) active.push("box");
    if (c.failed) active.push("failed-status");
  } else if (c.phase === "stage_box") active.push("window");
  else if (["begin", "prepare_desktop"].includes(c.phase)) active.push(c.phase);
  else return false;
  let last;
  const actual = await driver(active, (d) => {
    last = d;
  });
  return (
    last?.phase === c.phase &&
    actual === c.phase + (c.timeout ? ".timeout" : ".failed") &&
    flags.every((k) => last[k] === c[k]) &&
    ["failed", "progressReady"].every((k) => (last.native?.[k] ?? null) === c[k])
  );
}
export async function replayCheckpoints(facts, driver, cache = new Map()) {
  const results = { compared: 0, matched: 0, uniqueAttempts: 0 };
  const attempts = new Set();
  if (!driver?.version || driver.source !== "refs/tags/v" + driver.version) return results;
  for (const f of facts ?? []) {
    if (!f?.checkpoint || !f.account || !f.attempt || f.version !== driver.version) continue;
    const key = JSON.stringify([driver.revision, f.checkpoint]);
    if (!cache.has(key)) cache.set(key, await compare(f.checkpoint, driver));
    results.compared++;
    if (cache.get(key)) {
      results.matched++;
      attempts.add(f.attempt);
    }
  }
  results.uniqueAttempts = attempts.size;
  return results;
}
