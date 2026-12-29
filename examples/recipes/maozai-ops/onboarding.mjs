import { origin } from "../feishu-feedback/ai/view-link.mjs";
import { readFileSync } from "node:fs";
import { local, statsWindow } from "../feishu-feedback/ai/new-user-drag.mjs";

// The only source of page visits is a visible commit. A controller transition may never paint.
const labels = {
  entry: "欢迎页",
  "auth.nickname": "填写昵称",
  "auth.methods": "选择登录方式",
  "auth.wechat": "微信登录",
  "auth.passwordReset": "重置密码",
  intro: "创建介绍",
  guide: "拍照指引",
  upload: "上传照片",
  classification: "照片分类",
  profile: "宠物资料",
  "profile.name": "宠物名字",
  "profile.gender": "宠物性别",
  "profile.personality": "宠物性格",
  "profile.mbti": "性格类型",
  "profile.birthday": "宠物生日",
  "profile.account": "账号信息",
  questionnaireConfirm: "问卷确认",
  waiting: "等待处理",
  recovery: "恢复进度",
  handoff: "进入桌面",
  "creation.running": "生成中",
  "creation.failed": "生成失败页",
  "creation.ready": "生成准备就绪",
  "creation.canceled": "取消生成",
  "creation.rewards": "领取奖励",
  "adoption.rewards.bowl": "领取猫碗",
  "adoption.rewards.food": "领取猫粮",
  "adoption.rewards.stationery": "领取信纸",
  "adoption.rewards.stationery.acknowledged": "确认奖励",
  "adoption.box.ready": "等待开箱",
  "adoption.box.opening": "正在开箱",
  "adoption.guide.bowl.menu": "猫碗菜单",
  "adoption.guide.bowl.right-click": "右键猫碗",
  complete: "完成页",
};
const order = ["入口", "登录与注册", "照片准备", "填写资料", "生成与同步", "奖励与开箱", "桌面引导", "其他"];
function page(raw) {
  const k = raw.replace(/^(newPet|completedPetSync|incompleteSession)\./, "").split(/\.(busy|error)\./)[0];
  if (k === "entry") return [0, labels[k]];
  if (k.startsWith("auth.")) {
    if (labels[k]) return [1, labels[k]];
    if (k.startsWith("auth.support")) return [1, "登录帮助与协议"];
    const kind = k.includes("email") ? "邮箱" : "手机";
    const state = k.split(".").at(-1);
    return [
      1,
      {
        registered: kind + "登录",
        new: kind + "注册",
        codeSent: kind + "验证码",
        invitation: "填写邀请码",
        error: kind + "验证失败",
        idle: kind + "输入",
        checking: kind + "输入",
      }[state] || "登录验证",
    ];
  }
  if (["intro", "guide", "upload", "classification"].includes(k)) return [2, labels[k]];
  if (k.startsWith("profile") || k === "questionnaireConfirm") return [3, labels[k] || "填写宠物资料"];
  if (k === "detect") return [4, "检查已有宠物"];
  if (k === "confirm") return [4, raw.startsWith("incompleteSession.") ? "确认继续创建" : "确认同步"];
  if (k.startsWith("creation.") || ["waiting", "recovery", "handoff"].includes(k))
    return [
      4,
      raw.startsWith("completedPetSync.")
        ? "同步" + ({ running: "中", ready: "就绪", failed: "失败页" }[k.split(".").at(-1)] || "宠物")
        : labels[k] || "生成宠物",
    ];
  if (k.startsWith("adoption.guide") || k === "complete")
    return [
      6,
      labels[k] ||
        (/^adoption\.guide\.desktop\.\d+$/.test(k)
          ? "桌面引导 · 第 " + (Number(k.split(".").at(-1)) + 1) + " 步"
          : "桌面引导"),
    ];
  if (k.startsWith("adoption")) return [5, labels[k] || "领取奖励"];
  return [7, "未识别页面"];
}
function branch(path) {
  for (const k of path) {
    if (k.startsWith("newPet.")) return "创建新宠物";
    if (k.startsWith("completedPetSync.")) return "同步已有宠物";
    if (k.startsWith("incompleteSession.")) return "继续上次流程";
  }
  return "未选择路径";
}
export function report(rows) {
  const totals = { people: 0, attempts: 0, inactive: 0, quit: 0, ongoing: 0, completed: 0 };
  const pages = new Map(),
    paths = new Map();
  for (const [status, path, count, attempts] of rows) {
    if (
      !["completed", "inactive", "quit", "ongoing"].includes(status) ||
      !Array.isArray(path) ||
      !Number.isSafeInteger(count) ||
      !Number.isSafeInteger(attempts)
    )
      throw Error("invalid_onboarding_data");
    totals.people += count;
    totals.attempts += attempts;
    totals[status] += count;
    const steps = [];
    for (const state of path.length ? path : ["unknown"]) {
      const [rank, label] = page(state || "unknown");
      if (!pages.has(label))
        pages.set(label, {
          label,
          stage: order[rank],
          rank,
          reached: 0,
          inactive: 0,
          quit: 0,
          ongoing: 0,
          completed: 0,
        });
      if (steps.at(-1) !== label) steps.push(label);
    }
    for (const name of new Set(steps)) pages.get(name).reached += count;
    pages.get(steps.at(-1))[status] += count;
    const item = { status, steps, branch: branch(path) },
      key = JSON.stringify(item);
    if (!paths.has(key)) paths.set(key, { ...item, count: 0 });
    paths.get(key).count += count;
  }
  let beforeGeneration = 0,
    desktopWithoutCompletion = 0;
  for (const path of paths.values()) {
    if (path.status !== "inactive" && path.status !== "quit") continue;
    const ranks = path.steps.map((name) => pages.get(name).rank);
    if (ranks.every((r) => r < 4)) beforeGeneration += path.count;
    if (ranks.includes(6)) desktopWithoutCompletion += path.count;
  }
  return {
    totals,
    beforeGeneration,
    desktopWithoutCompletion,
    paths: [...paths.values()].sort((a, b) => b.count - a.count),
    pages: [...pages.values()].sort((a, b) => a.rank - b.rank || b.reached - a.reached),
    order,
  };
}
// Use one representative attempt per PostHog identity, never stitch pages from different attempts.
function journeySql(from, to) {
  const timestamp = (iso) => "fromUnixTimestamp64Milli(" + Date.parse(iso) + ")";
  return `SELECT multiIf(finished>0,'completed',finish_type='onboarding_abandoned','quit',latest<${timestamp(to)}-INTERVAL 30 MINUTE,'inactive','ongoing') AS status, lastpath AS steps, count() AS people, sum(n_attempts) AS attempts
FROM (SELECT pid,sum(done) AS finished,count() AS n_attempts,argMax(path,tuple(done>0,last_seen,attempt)) AS lastpath,argMax(last_event,tuple(last_seen,attempt)) AS finish_type,max(last_seen) AS latest
FROM (SELECT properties.onboarding_attempt_id AS attempt,argMin(person_id,timestamp) AS pid,max(timestamp) AS last_seen,countIf(event='onboarding_started') AS started,countIf(event='onboarding_completed') AS done,
argMax(event,tuple(timestamp,toInt64OrZero(toString(properties.event_sequence)))) AS last_event,
arrayMap(x->x.3,arraySort(groupUniqArrayIf(tuple(timestamp,toInt64OrZero(toString(properties.event_sequence)),toString(properties.state_id),uuid),event='onboarding_state_entered'))) AS path
FROM events WHERE timestamp>=${timestamp(from)} AND timestamp<${timestamp(to)} AND properties.analytics_source='app' AND properties.environment='prod' AND coalesce(toString(properties.is_test_user),'false')!='true' AND event LIKE 'onboarding_%' AND properties.onboarding_attempt_id IS NOT NULL GROUP BY attempt HAVING started>0) GROUP BY pid)
GROUP BY status,steps ORDER BY people DESC LIMIT 5001`;
}
export async function queryJourney(key, period, signal, send = fetch) {
  const { from, to } = statsWindow(period);
  const response = await send("https://us.posthog.com/api/projects/783473/query/", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
    redirect: "error",
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(35000)]) : AbortSignal.timeout(35000),
    body: JSON.stringify({ query: { kind: "HogQLQuery", query: journeySql(from, to) }, refresh: "blocking" }),
  });
  if (!response.ok) throw Error("onboarding_source_" + response.status);
  const result = await response.json();
  if (
    !Array.isArray(result.results) ||
    result.hasMore ||
    result.has_more ||
    result.results.length >= 5001 ||
    result.error
  )
    throw Error("onboarding_query_incomplete");
  return {
    ...report(result.results),
    range: [local(from).slice(0, 10), local(Date.parse(to) - 1).slice(0, 10)],
    asOf: local(to),
  };
}
export async function onboardingData(config, plan, signal) {
  const key = readFileSync(config.onboardingKeyFile, "utf8").trim();
  if (!/^phx_[\w-]+$/.test(key)) throw Error("onboarding_unavailable");
  const { asOf, range, ...data } = await queryJourney(key, plan.period, signal);
  const { scope, ...layout } = plan;
  return {
    layout,
    range,
    asOf,
    surface: {
      version: "1.0",
      createSurface: {
        surfaceId: "operations",
        catalogId: origin + "/catalog/operations/v1",
        components: [
          { id: "root", component: "Column", children: ["journey"] },
          { id: "journey", component: "Journey", payload: { "@path": "/Journey" } },
        ],
        dataModel: { Journey: data },
      },
    },
  };
}

export function journeyReply({ asOf, range, surface }) {
  const { totals, pages, beforeGeneration, desktopWithoutCompletion } = surface.createSurface.dataModel.Journey;
  const stops = pages.filter((p) => p.inactive + p.quit).sort((a, b) => b.inactive + b.quit - a.inactive - a.quit);
  const summary =
    range.join(" 至 ") +
    "（北京时间）\n" +
    totals.people +
    " 人进入，" +
    totals.completed +
    " 人完成，" +
    totals.quit +
    " 人主动退出，" +
    totals.inactive +
    " 人超过 30 分钟无活动，" +
    totals.ongoing +
    " 人仍在观察。" +
    (stops.length
      ? "\n最后停留最多的页面 · " +
        stops
          .slice(0, 3)
          .map((p) => p.label + " " + (p.quit + p.inactive) + " 人")
          .join("、")
      : "");
  return {
    asOf,
    range,
    totals,
    beforeGeneration,
    desktopWithoutCompletion,
    summary,
    pages,
    method:
      "首次可见即纳入，包含匿名访客。按 PostHog 身份去重；完成者取最后完成的一次，其他人取最后活动的一次。超过 30 分钟无活动仅代表推定流失，最后一页不代表原因。",
  };
}
