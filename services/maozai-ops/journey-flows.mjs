// Only rendered states are pages. Controller actions disambiguate legacy UI that reused one state.
const labels = {
  authentication_failed: "登录失败",
  auth_failed: "登录失败",
  invitation_failed: "邀请码验证失败",
  password_recovery_failed: "密码找回失败",
  adoption_open_bowl_failed: "打开猫碗失败",
  adoption_move_bowl_failed: "移动猫碗失败",
  adoption_enter_box_failed: "进入开箱失败",
  sync_detection_failed: "宠物检测失败",
  sync_failed: "同步失败",
  new_pet_creation_failed: "生成失败",
  action_failed: "页面操作失败",
  handoff_failed: "进入桌面失败",
};
const reason = (code) => (Object.hasOwn(labels, code) ? labels[code] : "操作失败");
const publicState = "newPet.officialSelection";
const errorPage = (state) => {
  if (state.endsWith(".creation.failed")) return state.startsWith("completedPetSync.") ? "同步失败" : "生成失败";
  if (state === "incompleteSession.confirm") return "未完成任务恢复";
  return "";
};

function decode([person, id, status, events, account, start, end, version = 1], claims) {
  if (
    !["completed", "quit", "inactive", "ongoing"].includes(status) ||
    !Array.isArray(events) ||
    !person ||
    !id ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    end < start
  )
    throw Error("invalid_onboarding_data");
  const adopted = claims.get(account)?.filter((t) => t >= start && t <= end) ?? [];
  let flow = "",
    pending = "",
    last = "",
    interrupted = false;
  const recovered = new Map(),
    issues = [],
    steps = [];
  // Flows v2 and v3 still share the upload route. Only v4 identifies the displayed page.
  const separateIntake = version >= 4;
  function issue(label, state, time, resumed = false) {
    issues.push({ label, state, time, resumed });
  }
  // A representative attempt can begin with an older restored screen or switch
  // from adoption to creation. Retain the welcome/login prefix, never join funnels.
  function select(next) {
    if (flow && flow !== next) {
      const entry = steps.lastIndexOf("entry");
      const prefix = entry >= 0 ? steps.slice(entry).filter((x) => x === "entry" || x.includes(".auth.")) : [];
      steps.splice(0, steps.length, ...prefix);
    }
    flow = next;
  }
  for (const [time, , event, raw = "", transition = "", outcome = "", code = ""] of events) {
    const state = raw || "";
    if (event === "onboarding_error") {
      const at = state === "newPet.upload" && !separateIntake ? last || "unknownUpload" : state || last;
      const label =
        code === "action_failed" && at === publicState
          ? "公共宠物选择失败"
          : code === "action_failed" && at === "newPet.upload"
            ? "照片操作失败"
            : reason(code);
      issue(label, at, time);
      continue;
    }
    if (event === "onboarding_abandoned") {
      interrupted = outcome === "interrupted";
      continue;
    }
    if (event === "onboarding_resumed") {
      if (interrupted) {
        issue("退出后重开", last, time, true);
        interrupted = false;
      }
      continue;
    }
    if (event === "onboarding_transition") {
      if (outcome !== "accepted" || !transition) continue;
      if (transition.includes(":NEW_PET_SELECTED:newPet.auth")) pending = "choice";
      if (
        transition.includes(":NEW_PET_SELECTED:newPet.upload") ||
        (pending === "choice" && transition.includes(":AUTH_SUCCEEDED:newPet.upload"))
      )
        pending = "public";
      if (transition.includes(":SESSION_EXPIRED:")) pending = flow;
      if (
        /:(NEW_PET_INTAKE_RESTORED|NEW_PET_GUIDE_CONTINUED|NEW_PET_INTRO_CONTINUED|NEW_PET_CLASSIFICATION_BACK):/.test(
          transition,
        ) ||
        transition.includes(":NEW_PET_SELECTED:newPet.intro")
      )
        pending = "new";
      if (transition.includes(":AUTH_SUCCEEDED:")) recovered.set("登录失败", { time, via: "登录通过" });
      continue;
    }
    if (event !== "onboarding_state_entered") continue;
    let visible = state;
    if (state === publicState) select("public");
    else if (state === "newPet.upload") {
      // Direct auth/selection -> upload was the official chooser. A visible
      // photo guide overrides account history. Never infer photos from upload alone.
      const next = pending === "choice" ? "" : pending || (flow === "new" || flow === "public" ? flow : "");
      if (separateIntake) select("new");
      else if (next === "public" || (!next && adopted.some((t) => t >= time))) select("public");
      else if (next === "new") select("new");
      else if (
        events.some(
          (e) =>
            e[0] >= time && e[2] === "onboarding_state_entered" && /^newPet\.(classification|profile|guide)/.test(e[3]),
        )
      )
        select("new");
      visible = flow === "public" ? publicState : flow === "new" ? state : "unknownUpload";
    } else if (/^newPet\.(intro|guide|classification|profile|questionnaireConfirm)/.test(state)) select("new");
    else if (
      state.startsWith("incompleteSession.") ||
      state === "completedPetSync.detect" ||
      state === "completedPetSync.confirm" ||
      state.startsWith("completedPetSync.auth.")
    )
      select("existing");
    else if (state.startsWith("completedPetSync.") && flow !== "public") select("existing");
    else if (state.startsWith("newPet.auth.") && flow === "existing") select("");
    if (
      state === "entry" ||
      state === "newPet.upload" ||
      state === publicState ||
      state === "newPet.guide" ||
      state === "newPet.intro"
    )
      pending = "";

    const problem = errorPage(state);
    if (problem && last !== state) issue(problem, state, time, false);
    if (state === "completedPetSync.creation.ready") recovered.set("同步失败", { time, via: "同步就绪" });
    if (/^(newPet|incompleteSession)\.creation\.ready$/.test(state)) {
      for (const label of ["生成失败", "未完成任务恢复"]) recovered.set(label, { time, via: "恢复就绪" });
    }
    if (/^(newPet\.(intro|guide|upload|officialSelection)|completedPetSync\.detect)$/.test(state)) {
      recovered.set("登录失败", { time, via: "登录通过" });
      if (state.startsWith("newPet.")) recovered.set("邀请码验证失败", { time, via: "继续创建" });
    }
    last = visible;
    steps.push(visible);
  }

  return { person, id, status, steps, flow, issues, recovered, end, claimed: flow === "public" && adopted.length > 0 };
}

const blank = () => ({ people: 0, completed: 0, resumed: 0, unconfirmed: 0 });
function count(bucket, key) {
  bucket.people++;
  bucket[key]++;
}

export function splitJourneys(rows, adoptions, page) {
  const claims = new Map(),
    people = new Map();
  for (const { account, at } of adoptions) {
    if (!claims.has(account)) claims.set(account, []);
    claims.get(account).push(at);
  }
  for (const row of rows) {
    const item = decode(row, claims);
    if (!people.has(item.person)) people.set(item.person, []);
    people.get(item.person).push(item);
  }
  const unassignedPages = new Map();
  const flows = { new: [], existing: [], public: [] },
    unassigned = { people: 0, choice: 0, ambiguous: 0 },
    incidents = blank(),
    groups = new Map(),
    all = [];
  for (const attempts of people.values()) {
    attempts.sort((a, b) => a.end - b.end || a.id.localeCompare(b.id));
    const chosen = attempts.findLast((x) => x.status === "completed") || attempts.at(-1);
    const { status, flow, steps, claimed } = chosen;
    const row = [status, steps, 1, attempts.length, claimed];
    all.push(row);
    if (Object.hasOwn(flows, flow)) flows[flow].push(row);
    else {
      unassigned.people++;
      const lastPage = page(steps.at(-1) || "unknown")[1];
      unassignedPages.set(lastPage, (unassignedPages.get(lastPage) || 0) + 1);
      if (steps.includes("unknownUpload")) unassigned.ambiguous++;
      else unassigned.choice++;
    }
    const problems = attempts.flatMap((a) => a.issues);
    if (!problems.length) continue;
    problems.sort((a, b) => a.time - b.time);
    function after(hit) {
      const complete = attempts.findLast((a) => a.status === "completed" && a.end >= hit.time);
      const final = complete || attempts.at(-1);
      const progress = attempts
        .map((a) => a.recovered.get(hit.label))
        .find((r) => r && r.time >= hit.time && r.time <= final.end);
      return {
        final,
        result: complete ? "completed" : hit.resumed || progress ? "resumed" : "unconfirmed",
        via: progress?.via,
      };
    }
    count(incidents, after(problems.at(-1)).result);
    for (const label of new Set(problems.map((x) => x.label))) {
      const hits = problems.filter((x) => x.label === label),
        hit = hits.at(-1);
      const { final, result, via } = after(hit);
      if (!groups.has(label)) groups.set(label, { label, ...blank(), events: 0, routes: new Map() });
      const group = groups.get(label);
      count(group, result);
      group.events += hits.length;
      const route = {
        from: page(hit.state || "unknown")[1],
        via: via || (hit.label === "退出后重开" ? "重新启动" : ""),
        last: page(final.steps.at(-1) || "unknown")[1],
        result,
        status: final.status,
      };
      const key = JSON.stringify(route);
      if (!group.routes.has(key)) group.routes.set(key, { ...route, count: 0 });
      group.routes.get(key).count++;
    }
  }
  incidents.groups = [...groups.values()]
    .map((g) => ({ ...g, routes: [...g.routes.values()] }))
    .sort((a, b) => b.people - a.people);
  unassigned.last = [...unassignedPages].map(([label, count]) => ({ label, count }));
  return { flows, unassigned, incidents, all };
}
