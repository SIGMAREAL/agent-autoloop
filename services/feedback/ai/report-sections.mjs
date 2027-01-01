// Presentation only. Never derive approval state from narrative or diagram content.
const stages = new Map([
  ["newPet.creation.running", "创建进行中"],
  ["newPet.creation.failed", "创建失败"],
  ["newPet.creation.ready", "接回准备完成"],
  ["adoption.box.opening", "开箱"],
  ["newPet.questionnaireConfirm", "确认信息"],
]);
const labels = {
  "conversation.feedback": "反馈原件",
  "github.release": "版本源码",
  "petwins.creation.timeline": "创建遥测",
  "posthog.transitions": "PostHog 路径",
};
const statuses = {
  matched: "已核对",
  candidate: "唯一候选",
  missing: "无匹配",
  unknown: "证据不足",
  ambiguous: "多个候选",
  unavailable: "查询不可用",
};
export function incidentSection(runtime) {
  const f = runtime?.incident;
  if (!f) return "";
  const rows = (f.transitions ?? []).map((item) => {
    const [at, state, env] = item.split(" ");
    return "| " + at + " | " + (stages.get(state) ?? state) + " | " + (env === "[dev]" ? "dev" : "prod") + " |";
  });
  return [
    "## 现场与版本",
    f.environment && "**原始环境**　" + f.environment,
    f.pixels && "**原图**　" + f.pixels + " 像素，实际窗口尺寸未上报。",
    f.release && "**历史源码**　" + f.release.sha.slice(0, 10) + " · " + f.release.kind,
    runtime.tested && "**实测提交**　" + runtime.tested.slice(0, 10),
    f.timeline && "**后台记录**　" + f.timeline,
    rows.length &&
      [
        "### 界面状态变化（北京时间）",
        "| 时间 | 页面状态 | 上报环境 |",
        "| --- | --- | --- |",
        ...rows,
        "",
        "状态变化仅反映页面显示结果。",
      ].join("\n"),
    f.checks.map(({ id, status }) => (labels[id] || id) + " · " + (statuses[status] || "待核实")).join("　"),
  ]
    .filter(Boolean)
    .join("\n\n");
}
export function designSection(steps) {
  if (!steps?.length) return "";
  const nodes = steps.map(
    (s, i) => "n" + i + '["' + s.replace(/[^\p{L}\p{N} _.、，。/()-]/gu, " ").slice(0, 44) + '"]',
  );
  return ["### 方案设计", "```mermaid", "flowchart TD", nodes.join(" --> "), "```"].join("\n");
}
