// Presentation only. Never derive approval state from narrative or diagram content.
const stages = new Map([
  ["newPet.intro", "开始添加宠物"],
  ["newPet.guide", "查看创建指引"],
  ["newPet.upload", "选择照片或公共宠物"],
  ["newPet.classification", "确认宠物类型"],
  ["newPet.profile", "填写宠物信息"],
  ["newPet.profile.name", "填写名字"],
  ["newPet.profile.gender", "选择性别"],
  ["newPet.profile.personality", "选择性格"],
  ["newPet.profile.mbti", "填写性格类型"],
  ["newPet.profile.birthday", "填写生日"],
  ["newPet.adoption.rewards.bowl.busy.open_bowl", "打开食盆奖励"],
  ["newPet.adoption.rewards.bowl.busy.move_bowl", "移动食盆"],
  ["newPet.adoption.rewards.stationery.acknowledged", "已确认信纸奖励"],
  ["newPet.adoption.rewards.stationery.acknowledged.busy.enter_box", "进入开箱页面"],
  ["newPet.creation.running", "创建进行中"],
  ["newPet.creation.failed", "创建失败"],
  ["newPet.creation.ready", "宠物已准备好"],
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
function stateLabel(state) {
  if (state.startsWith("adoption.guide.desktop.")) return "桌面引导 " + state.split(".").at(-1);
  if (state.startsWith("newPet.adoption.rewards."))
    return "领取物品 · " + ({ bowl: "食盆", food: "食物", stationery: "信纸" }[state.split(".")[3]] || "新手奖励");
  return state;
}
const events = new Map(
  Object.entries({
    session_started: "开始创建宠物",
    creation_backend_job_started: "后台开始处理",
    creation_texture_started: "开始生成外观",
    creation_client_submitted: "应用提交创建请求",
    creation_native_phase_started: "本地处理开始",
    creation_submission_attempt_started: "尝试提交",
    creation_submission_accepted: "提交已受理",
    creation_native_phase_completed: "本地处理完成",
    creation_workflow_timing: "记录流程耗时",
    creation_native_asset_timing: "记录本地素材耗时",
    creation_local_pet_created: "本地已创建宠物",
    creation_native_job_completed: "本地任务结束",
    creation_completion_runtime_started: "开始准备在桌面显示",
    creation_completion_failed: "未能完成创建流程",
    creation_completion_runtime_observed: "创建进度",
    creation_desktop_preparation_observed: "桌面准备进度",
    device_drag: "同一设备在失败后首次拖动宠物（不能确定是哪只）",
    subscribe: "订阅状态",
    begin: "启动",
    stage_box: "准备开箱",
    prepare_desktop: "请求桌面准备",
    await_ack: "等待桌面应答",
    waiting_for_readiness: "等待桌面准备好",
    prepare_received: "桌面收到请求",
    ack_issued: "桌面发出应答",
    capture: "获取画面",
    await_box: "等待开箱",
    ready: "桌面就绪",
    failed: "失败",
    completed: "完成",
    started: "开始",
    running: "进行中",
    success: "成功",
    info: "记录",
  }),
);
export function incidentSection(runtime) {
  const f = runtime?.incident;
  if (!f) return "";
  const rows = (f.events ?? []).map(([time, event, phase, status]) => [
    time,
    [event, phase, status]
      .filter(Boolean)
      .map((x) => events.get(x) || x)
      .join(" · "),
    "后台记录",
  ]);
  for (const item of f.transitions ?? []) {
    const fields = item.split(" ");
    const day = fields[0].includes("-") ? fields.shift() : null;
    const [at, state, env] = fields;
    rows.push([
      [day, at].filter(Boolean).join(" "),
      stages.get(state) ?? stateLabel(state),
      env === "[dev]" ? "界面 dev" : "界面 prod",
    ]);
  }
  rows.sort((a, b) => a[0].localeCompare(b[0]));
  return [
    "## 现场与版本",
    f.environment && "**原始环境**　" + f.environment,
    f.pixels && "**原图**　" + f.pixels + " 像素，实际窗口尺寸未上报。",
    f.release && "**历史源码**　" + f.release.sha.slice(0, 10) + " · " + f.release.kind,
    runtime.tested && "**实测提交**　" + runtime.tested.slice(0, 10),
    f.timeline && "**后台记录**　" + f.timeline,
    rows.length &&
      [
        "### 按时间排列的现场记录",
        "| 时间 | 发生了什么 | 来源 |",
        "| --- | --- | --- |",
        ...rows.map((row) => "| " + row.join(" | ") + " |"),
        "",
        "同名宠物仅作候选匹配。界面记录限本次会话可查询的路径，不能据此推断用户点击。后台记录限同一创建任务首日。",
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
