import { splitJourneys } from "./journey-flows.mjs";
import { queryProductionData } from "../feishu-feedback/ai/production-data.mjs";
import { origin, onboardingNames } from "../feishu-feedback/ai/view-link.mjs";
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
  if (raw === "newPet.officialSelection") return [2, "选择公共宠物"];
  if (raw === "unknownUpload") return [7, "选择页待确认"];
  if (raw === "newPet.auth" || raw === "completedPetSync.auth") return [1, "登录验证"];
  if (raw === "completedPetSync.recovery") return [4, "同步恢复页"];
  if (raw === "incompleteSession.recovery") return [4, "恢复未完成任务"];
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
export function report(rows, flow) {
  const stages = order.slice();
  if (flow === "new") stages[4] = "生成宠物";
  if (flow === "existing") stages[4] = "同步与恢复";
  if (flow === "public") {
    stages[2] = "选择公共宠物";
    stages[4] = "同步领养宠物";
  }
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
          stage: stages[rank],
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
    const item = {
        status,
        steps,
        branch:
          flow === "public"
            ? "领养公共宠物"
            : flow === "existing"
              ? path.some((s) => s.startsWith("incompleteSession."))
                ? "继续上次流程"
                : "同步已有宠物"
              : branch(path),
      },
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
    order: stages,
  };
}
// Keep account and attempt identifiers inside this process. Match only claims
// made during the observed attempt; previous ownership is not an adoption.
function journeySql(from, to) {
  const ms = (iso) => "fromUnixTimestamp64Milli(" + Date.parse(iso) + ")";
  return `SELECT toString(pid), attempt,
 multiIf(done>0,'completed',last_event='onboarding_abandoned' AND last_outcome!='upgraded','quit',latest<${ms(to)}-INTERVAL 30 MINUTE,'inactive','ongoing'),
 timeline,account,toUnixTimestamp64Milli(first_seen),toUnixTimestamp64Milli(latest),version
 FROM (SELECT properties.onboarding_attempt_id AS attempt,argMin(person_id,timestamp) AS pid,
 min(timestamp) AS first_seen,max(timestamp) AS latest, countIf(event='onboarding_started') AS started,
 countIf(event='onboarding_completed') AS done,max(toInt64OrZero(toString(properties.flow_version))) AS version,
 argMax(distinct_id,tuple(timestamp,toInt64OrZero(toString(properties.event_sequence)))) AS account,
 argMax(event,tuple(timestamp,toInt64OrZero(toString(properties.event_sequence)))) AS last_event, argMax(coalesce(toString(properties.outcome),''),tuple(timestamp,toInt64OrZero(toString(properties.event_sequence)))) AS last_outcome,
 arraySort(groupArrayIf(tuple(toUnixTimestamp64Milli(timestamp),toInt64OrZero(toString(properties.event_sequence)),event,
 toString(properties.state_id),toString(properties.transition_id),toString(properties.outcome),toString(properties.error_code)),
 event IN ('onboarding_state_entered','onboarding_error','onboarding_abandoned','onboarding_resumed') OR
 (event='onboarding_transition' AND properties.outcome='accepted'))) AS timeline
 FROM events WHERE timestamp>=${ms(from)} AND timestamp<${ms(to)} AND properties.analytics_source='app'
 AND properties.environment='prod' AND coalesce(toString(properties.is_test_user),'false')!='true'
 AND event LIKE 'onboarding_%' AND properties.onboarding_attempt_id IS NOT NULL
 GROUP BY attempt HAVING started>0) ORDER BY first_seen,attempt LIMIT 5001`;
}
export function analyze(rows, claims = []) {
  const { flows, unassigned, incidents, all } = splitJourneys(rows, claims, page);
  const summary = report(all);

  const sections = Object.fromEntries(
    Object.entries(flows).map(([key, items]) => [
      key,
      { ...report(items, key), claimed: items.filter((x) => x[4]).length },
    ]),
  );
  return { ...summary, flows: sections, unassigned, incidents };
}
async function claimsFor(config, rows, from, to, signal) {
  const users = [
    ...new Set(
      rows
        .filter((r) =>
          r[3].some(
            (e) => e[2] === "onboarding_state_entered" && ["newPet.upload", "newPet.officialSelection"].includes(e[3]),
          ),
        )
        .map((r) => r[4])
        .filter((uid) => /^[a-zA-Z0-9_-]{1,100}$/.test(uid)),
    ),
  ];
  const claims = [];
  for (let i = 0; i < users.length; i += 150) {
    const ids = users
      .slice(i, i + 150)
      .map((uid) => "'" + uid + "'")
      .join(",");
    const sql = `SELECT user_id::text AS account, floor(extract(epoch from created_at)*1000)::bigint AS at
   FROM public.petwins_public_pet_adoptions WHERE created_at>=to_timestamp(${Date.parse(from)}/1000.0)
   AND created_at<to_timestamp(${Date.parse(to)}/1000.0) AND user_id::text IN (${ids})`;
    const result = await queryProductionData(config, { sql, limit: 1000 }, signal);
    if (!result.complete || !result.readOnly || !Array.isArray(result.rows))
      throw Error("onboarding_claims_incomplete");
    claims.push(...result.rows);
  }
  return claims;
}
export async function queryJourney(key, period, signal, send = fetch, database) {
  const { from, to } = statsWindow(period);
  const result = await queryEvents(key, journeySql(from, to), signal, send);
  const claims = database ? await claimsFor(database, result.results, from, to, signal) : [];
  return {
    ...analyze(result.results, claims),
    range: [local(from).slice(0, 10), local(Date.parse(to) - 1).slice(0, 10)],
    asOf: local(to),
  };
}
export async function onboardingData(config, plan, signal) {
  const key = readFileSync(config.onboardingKeyFile, "utf8").trim();
  if (!/^phx_[\w-]+$/.test(key)) throw Error("onboarding_unavailable");
  const { asOf, range, ...data } = await queryJourney(key, plan.period, signal, fetch, config.operationsStats);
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

export function journeyReply({ asOf, range, surface, layout }) {
  const { totals, flows, incidents, unassigned } = surface.createSurface.dataModel.Journey;
  const tab = layout.onboardingView;
  const title = range.join(" 至 ") + "（北京时间）";
  const perFlow = Object.fromEntries(
    Object.entries(flows).map(([key, f]) => [
      key,
      {
        totals: f.totals,
        pages: f.pages,
        claimed: f.claimed,
        beforeGeneration: f.beforeGeneration,
        desktopWithoutCompletion: f.desktopWithoutCompletion,
      },
    ]),
  );
  function line(key) {
    const f = flows[key],
      t = f.totals;
    const stops = f.pages
      .filter((p) => p.inactive + p.quit)
      .sort((a, b) => b.inactive + b.quit - (a.inactive + a.quit));
    const lead =
      onboardingNames[key] +
      " " +
      t.people +
      " 人，完成 " +
      t.completed +
      " 人" +
      (key === "public" ? "，已核实领养 " + f.claimed + " 人" : "");
    if (!tab || !t.people) return lead;
    return (
      lead +
      "，主动退出 " +
      t.quit +
      " 人，超时未继续 " +
      t.inactive +
      " 人，观察中 " +
      t.ongoing +
      " 人。" +
      (stops.length
        ? "\n停留最多 · " +
          stops
            .slice(0, 3)
            .map((p) => p.label + " " + (p.quit + p.inactive) + " 人")
            .join("、")
        : "")
    );
  }
  const issues =
    "异常与恢复 " +
    incidents.people +
    " 人，后续完成 " +
    incidents.completed +
    " 人，已恢复未完成 " +
    incidents.resumed +
    " 人，未确认恢复 " +
    incidents.unconfirmed +
    " 人";
  const summary = [
    title,
    ...(tab === "issues"
      ? [issues, ...incidents.groups.slice(0, 4).map((g) => g.label + " " + g.people + " 人")]
      : tab
        ? [line(tab)]
        : [
            "进入引导 " +
              totals.people +
              " 人，完成 " +
              totals.completed +
              " 人，超时未继续 " +
              totals.inactive +
              " 人，主动退出 " +
              totals.quit +
              " 人，观察中 " +
              totals.ongoing +
              " 人。",
            ...Object.keys(flows).map(line),
            "未分流 " + unassigned.people + " 人",
            issues + "（与流程重叠）",
          ]),
  ].join("\n");
  return {
    asOf,
    range,
    totals,
    flows: perFlow,
    unassigned,
    incidents,
    summary,
    method:
      "全体按 PostHog 身份去重，分流使用最后完成、否则最近活动的一次。新用户指自带照片创建路径，包含未注册访客，不等同于新增账号。公共宠物单独统计，已领养按当次服务端记录核实。异常跨尝试且可与前三类重叠，单纯超时不算异常。页面停留无法证明失败原因。",
  };
}

export async function queryEvents(key, query, signal, send = fetch) {
  const response = await send("https://us.posthog.com/api/projects/783473/query/", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
    redirect: "error",
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(35000)]) : AbortSignal.timeout(35000),
    body: JSON.stringify({ query: { kind: "HogQLQuery", query }, refresh: "blocking" }),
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
  return result;
}
