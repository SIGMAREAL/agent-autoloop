// Old reports can still be read. New model runs must fill the structured evidence check.
export const guidance =
  "checks.owner 写哪些组件或系统实际负责出错的各环节。alternative 写另一种解释及反证，discriminator 写能区分两种解释的下一项具体观测。experiment 为 target（实际运行目标场景）、partial（局部或模拟）或 none（未测），只有 target 能判断原故障复现与否。basis 只按拟改动的证据选 primary（已证实主因）、secondary（只能独立证实次生问题）、unknown（待查，不能批准修改）。逐条校正 inquiry.reviewGaps，禁止为获批虚报证据。";
export function omissions(a) {
  const c = a.checks;
  if (!c) return [];
  const gaps = [];
  if (c.experiment !== "target" && a.reproduction !== "not_run") gaps.push("局部或模拟不能判定原故障是否复现。");
  if (c.basis === "unknown" && a.ready) gaps.push("没有独立证据，暂不能提交改动。");
  if (!c.owner?.trim() || !c.alternative?.trim() || !c.discriminator?.trim())
    gaps.push("核对实际负责环节、另一种解释和能区分两者的观测。");
  return gaps;
}
export function reconcile(a) {
  if (omissions(a).length) a.ready = false;
  if (a.checks && a.checks.experiment !== "target") a.reproduction = "not_run";
  return a;
}
