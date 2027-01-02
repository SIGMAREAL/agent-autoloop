// Build only claims supported by the scoped reads. Rank labels identify equality, never chronology.
function elapsed(ms) {
  return +ms > 0 && Number.isSafeInteger(+ms) ? "（" + +ms / 1000 + " 秒）" : "";
}
function compareAttempts(rows) {
  const matches = rows.filter((r) => r.event === "creation_completion_failed" && +r.incident === 1);
  if (matches.length !== 1 || matches[0].phase !== "await_ack") return [];
  const failed = matches[0],
    index = rows.indexOf(failed);
  const result = ["这次接回等待桌面确认时失败" + elapsed(failed.duration) + "。"];
  const later = rows
    .slice(index + 1)
    .filter(
      (r) =>
        r.pet &&
        r.pet === failed.pet &&
        r.operation &&
        r.operation === failed.operation &&
        r.request &&
        failed.request &&
        r.request !== failed.request &&
        +r.attempt > +failed.attempt,
    );
  const ready = later.find(
    (r) => r.phase === "ready" && r.desktop === "true" && r.captured === "true" && r.box === "true",
  );
  if (ready) {
    const ack = later
      .slice(0, later.indexOf(ready))
      .find((r) => r.request === ready.request && r.phase === "await_ack" && r.desktop === "true");
    result.push(
      "同一任务、同一只宠物的后续请求" +
        (ack ? "收到了桌面确认" + elapsed(ack.elapsed) + "，" : "") +
        "已准备好" +
        elapsed(ready.elapsed) +
        "。",
    );
  }
  return result;
}
export function contrast({ handoff, journey }) {
  const result = Array.isArray(handoff) ? compareAttempts(handoff) : [];
  const after = Array.isArray(journey) ? journey.filter((e) => e.after) : [];
  for (const env of ["prod", "dev"]) {
    const events = after.filter((e) => e.env === env);
    const facts = [
      events.some((e) => e.event === "onboarding_completed") && "完成引导",
      events.some((e) => e.event === "ordinary.action_completed" && e.action === "pet.drag") && "成功拖拽",
    ].filter(Boolean);
    if (facts.length) result.push("同一应用会话随后记录到" + facts.join("、") + "（" + env + "，仅会话级证据）。");
  }
  return result.join("");
}
