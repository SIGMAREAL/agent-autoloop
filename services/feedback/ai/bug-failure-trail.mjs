// Reuse the native envelope. A process can outlive its signed-in account.
const kinds = new Map([
  ["ordinary.screen_viewed", "Screen"],
  ["ordinary.page_load", "Page"],
  ["ordinary.action_started", "Start"],
  ["ordinary.action_completed", "Done"],
  ["ordinary.action_failed", "Failed"],
  ["ordinary.action_cancelled", "Cancelled"],
  ["onboarding_transition", "Transition"],
  ["onboarding_error", "Error"],
  ["$identify", null],
]);
export async function readFailureTrail(sid, anchor, owner, query) {
  if (
    !/^[A-Za-z0-9_-]{16,128}$/.test(sid) ||
    !Number.isSafeInteger(anchor) ||
    typeof owner !== "string" ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(owner)
  )
    return [];
  const { results } = await query(`SELECT properties.session_id, properties.$session_id,
    toUnixTimestamp64Milli(timestamp), properties.event_sequence, event, properties.action_name,
    if(distinct_id='${owner}',1,0), properties.onboarding_attempt_id, properties.action_id
    FROM events WHERE properties.session_id='${sid}' AND properties.$session_id='${sid}'
    AND event IN ('${[...kinds.keys()].join("','")}') AND properties.analytics_source='app'
    AND properties.environment='prod' AND coalesce(toString(properties.is_test_user),'false')!='true'
    AND timestamp BETWEEN fromUnixTimestamp64Milli(${anchor - 435000}) AND fromUnixTimestamp64Milli(${anchor})
    ORDER BY toInt64(properties.event_sequence) ASC LIMIT 501`);
  if (results.length >= 501) return [];
  const failures = [];
  let steps = [],
    last = 0,
    previous;
  for (const row of results) {
    const [session, native, time, sequence, event, action, matches, attempt, operation] = row;
    const seq = Number(sequence),
      ms = Number(time);
    if (
      session !== sid ||
      native !== sid ||
      !Number.isSafeInteger(ms) ||
      ms > anchor ||
      ms < anchor - 435000 ||
      !Number.isSafeInteger(seq) ||
      seq <= 0 ||
      !kinds.has(event)
    )
      return [];
    if (seq === last && JSON.stringify(row) === previous) continue;
    if (seq <= last) return [];
    last = seq;
    previous = JSON.stringify(row);
    const kind = kinds.get(event);
    if (!kind || Number(matches) !== 1) {
      steps = [];
      continue;
    }
    steps = steps.filter((s) => ms >= s.ms && ms - s.ms <= 120000 && s.attempt === attempt);
    steps.push({ ms, attempt, operation, value: seq + ":" + kind });
    if (ms < anchor - 315000 || (kind !== "Failed" && kind !== "Error")) continue;
    if (kind === "Failed" && (!action || !operation)) continue;
    const trail = steps
      .filter((s) => !s.operation || s.operation === operation)
      .slice(-6)
      .map((s) => s.value)
      .join(">");
    failures.push([sid, ms, action, trail]);
  }
  return failures;
}
