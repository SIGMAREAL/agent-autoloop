// A release guard establishes why that operation was rejected. It does not explain the user's whole incident.
const rules = {
  disk: {
    terminal: "resourceFailed",
    source: "renderer",
    file: "crates/runtime-content/src/store.rs",
    guard: "fs2::available_space(&self.root)? > disk_required.saturating_add(64 * 1024 * 1024)",
    message: "insufficient storage for runtime content",
    detail: "可用空间未超过资源预算加 64 MiB",
  },
  grantTTL: {
    source: "renderer",
    file: "crates/runtime-content/src/delivery.rs",
    guard: "grant.expires_at_ms - grant.issued_at_ms <= 86_400_000",
    message: "invalid CDN grant lifetime",
    detail: "CDN 时间校验拒绝，具体时间条件未知",
  },
  unauthorized: {
    source: "start",
    file: "src/pet_creation_runtime/cloud_creation.rs",
    guard: "if status != 200",
    message: "cloud model configuration unavailable: HTTP {status}",
    detail: "模型配置返回 401，被客户端拒绝",
  },
};
export function verifiedRules(driver) {
  const result = { version: driver?.version, rules: new Set() };
  if (!driver?.version || driver.source !== "refs/tags/v" + driver.version || !driver.readRelease) return result;
  for (const [name, rule] of Object.entries(rules)) {
    try {
      const text = driver.readRelease("src-tauri/" + rule.file);
      const parts = text.split('"' + rule.message + '"');
      if (parts.length === 2 && parts[0].slice(-300).includes(rule.guard)) result.rules.add(name);
    } catch {
      /* Unknown revisions cannot establish the predicate. */
    }
  }
  return result;
}

export function attribute(row, release) {
  const facts = row.facts ?? [];
  const direct = [];
  const seen = new Set();
  const full = facts.length === Number(row.total) && facts.length > 0 && !row.truncated;
  const gaps = new Set();
  if (!full) gaps.add(row.total ? "incomplete" : "no-failure-event");
  if (row.linked) gaps.add("upstream-origin");
  if (row.no_receipt) gaps.add("receiver-or-telemetry");
  for (const event of facts) {
    const rule = rules[event.reason];
    if (
      !rule ||
      !event.exact ||
      event.source !== rule.source ||
      !event.account ||
      !event.attempt ||
      !event.version ||
      event.version !== release.version ||
      !release.rules.has(event.reason)
    )
      continue;
    const key = event.reason + "." + event.attempt;
    if (seen.has(key)) continue;
    seen.add(key);
    direct.push({ scope: "operation", attempt: event.attempt, reason: event.reason, detail: rule.detail });
  }
  if (!direct.length) gaps.add("unverified-trigger");
  // A single release guard can explain a terminal rejection, but never a recovered job,
  // a mixture of retries, or a broader symptom such as the origin of an HTTP error.
  const only = facts[0];
  const boundary = rules[only?.reason]?.terminal;
  const witnessed =
    full && facts.length === 1 && boundary && only.chain?.level === "L2" && only.chain[boundary] === true;
  if (
    witnessed &&
    row.devices === 1 &&
    row.status === "failed" &&
    !row.ready &&
    !row.after_failure &&
    !row.other_ready &&
    !row.linked &&
    !row.no_receipt &&
    !row.unlinked &&
    direct.length === 1
  ) {
    return { level: "L4", scope: "incident", direct, gaps: [] };
  }
  if (!facts.length || facts.some((e) => !e.chain || e.chain.level === "L1")) gaps.add("no-contiguous-trace");
  else gaps.add("unverified-propagation");
  return {
    level: direct.length || row.linked ? "L3" : row.total || row.outcome === "status-conflict" ? "L2" : "L1",
    direct,
    gaps: [...gaps],
  };
}
