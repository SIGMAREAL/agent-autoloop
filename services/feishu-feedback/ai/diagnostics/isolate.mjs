// A driver receives only the enabled switches. Every call starts in a fresh fixture.
// Reproduce the same failure twice, test both necessity and sufficiency and restore.
export async function isolate(factors, execute) {
  if (
    !Array.isArray(factors) ||
    !factors.length ||
    factors.length > 16 ||
    new Set(factors).size !== factors.length ||
    factors.some((k) => typeof k !== "string" || !/^[-.a-z0-9_]{1,64}$/i.test(k))
  )
    throw Error("invalid factors");
  const trials = [];
  const result = (state, factor) => ({ state, factor, trials });
  async function probe(active) {
    const signature = await execute([...active]);
    if (typeof signature !== "string" || !/^[-.a-z0-9_]{1,96}$/i.test(signature)) throw Error("missing observation");
    trials.push({ active: [...active], signature });
    return signature;
  }
  try {
    if ((await probe([])) !== "ok") return result("invalid-control");
    const failure = await probe(factors);
    if ((await probe(factors)) !== failure) return result("unstable");
    if (failure === "ok") return result("not-reproduced");
    const causes = [];
    for (const k of factors) {
      const removed = await probe(factors.filter((f) => f !== k));
      const alone = await probe([k]);
      if (removed === "ok" && alone === failure) causes.push(k);
      else if (removed !== failure || alone !== "ok") return result("confounded");
    }
    if (causes.length !== 1) return result("confounded");
    const [factor] = causes;
    if (
      (await probe(factors)) !== failure ||
      (await probe(factors.filter((k) => k !== factor))) !== "ok" ||
      (await probe([factor])) !== failure ||
      (await probe([])) !== "ok"
    )
      return result("unstable");
    return result("isolated", factor);
  } catch {
    return result("unavailable");
  }
}
