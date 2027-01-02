import { designSection, incidentSection } from "./report-sections.mjs";
import { cardLayout, feedbackForm as form } from "../../../packages/a2ui/design.mjs";
import { saveView } from "@agent-autoloop/a2ui";
import { savePlan, origin } from "../../../packages/a2ui/pages.mjs";
import { choices } from "./bug-review.mjs";
import { privateData } from "./tools.mjs";
const status = { reproduced: "已复现", not_reproduced: "未复现", not_run: "未实测" };
export function planView(p, { url, edit = false } = {}) {
  const a = p.analysis,
    result = p.invalid
      ? "已被新方案替代"
      : p.decision
        ? choices[p.decision]
        : p.eligible
          ? "等你审核"
          : a.runtime?.inquiry
            ? "排查结论 · 暂不修改"
            : "需要补充证据";
  const model = {},
    c = cardLayout(url ? "reply" : "feedback", "修复方案 · " + p.repo + " #" + p.number + " · " + result, model);
  const line = (id, s, variant) => {
    model[id] = s;
    c.children.push(c.text(id, { "@path": "/" + id }, variant));
  };
  const title = privateData(p.title) ? "查看原工单" : p.title.replace(/[<>@\r\n]/g, " ").slice(0, 78);
  const b = a.brief;
  line("headline", b?.title || title);
  if (p.decision === "ask")
    line("question", "请反馈人补充 · " + (p.note || a.gap || "请补充版本、具体操作和异常结果。"));
  if (p.result === "stale" || p.result === "failed") line("failed", "修复未提交，需人工复核。");
  line("summary", a.symptom);
  if (b) {
    line("outcome", "最后怎么样了　" + b.outcome);
    line("cause", "为什么会这样　" + b.cause);
    line("intent", "建议　" + b.change);
    line("decision", p.eligible ? "**本次批准能解决什么**" : "**目前能确定什么**");
    line("benefit", (p.eligible ? "✅ " : "") + b.benefit);
    line("remaining", "❌ " + b.remaining);
    line("followup", "深入排查　" + b.investigation);
    const t = a.runtime?.inquiry;
    if (t) {
      if (!url && t.comparison) line("comparison", "前后对照　" + t.comparison);
      const stop = {
        resolved: "已定位",
        secondary: "只定位了次生问题，主因仍待查",
        emergency: "紧急问题",
        exhausted: "现有证据已查完，有新反馈时继续",
        budget: "已达本轮调查上限",
        interrupted: "追查超时，保留前一轮结果",
        unavailable: "部分记录查询失败",
      };
      const name = { handoff: "交接记录", process: "进程记录", journey: "界面事件" };
      line(
        "inquiry",
        "只读排查 " +
          t.rounds +
          " 轮 · " +
          [...t.reads.map((r) => name[r.source] + (r.count === null ? "不可用" : r.count + " 条")), stop[t.stop]].join(
            " · ",
          ),
        "caption",
      );
    }
  }
  if (!url) {
    const incident = incidentSection(a.runtime);
    if (incident) {
      model.incident = incident;
      c.children.push(
        c.node("history", "Modal", {
          trigger: c.text("openHistory", "查看完整时间线与现场证据（北京时间）"),
          content: c.node("eventList", "Column", { children: [c.text("incident", { "@path": "/incident" })] }),
        }),
      );
    }
  }
  if (!url || !b) {
    if (!url) line("experiment", "## 复现实验");
    if (a.checks) {
      line("owner", "发生在哪一步　" + a.checks.owner);
      line("alternative", "另一种解释与反证　" + a.checks.alternative);
      line("discriminator", "怎么区分　" + a.checks.discriminator);
    }
    line("reproduction", "复现 · " + (status[a.reproduction] || "未实测") + "\n" + a.steps);
    if (a.runtime) {
      const { host, unit, browser, video, failed, model } = a.runtime;
      const node = host === "mini" ? "Mac mini" : host === "book" ? "MacBook" : "本机";
      const details = Number.isInteger(browser)
        ? " · 单测 " +
          unit +
          " 组 · 浏览器 " +
          browser +
          " 次 · 录像 " +
          video +
          " 段" +
          (failed ? " · 失败尝试 " + failed + " 次" : "")
        : "";
      line(
        "environment",
        "排查环境 · " +
          node +
          (model ? " · " + model : "") +
          (a.runtime.effort ? " · " + a.runtime.effort : "") +
          details,
        "caption",
      );
    }
    line("reason", (a.ready && !a.gap ? "原因" : "初步判断") + " · " + (a.root || "尚未定位"));
    line("evidence", "依据 · " + (a.evidence || "待核实"), "caption");
    if (a.gap || a.emergency) line("missing", a.emergency ? "紧急问题，请人工接手。" : "待补充 · " + a.gap);
    c.children.push(c.node("split", "Divider"));
    if (!url) line("proposal", "## 建议与验收");
    line("fix", "修复方案 · " + (a.fix || "暂不修改"));
    if (!url && a.design?.length) line("design", designSection(a.design));
    line("scope", "范围 · " + a.scope + "\n风险 · " + a.risk + "\n预计工作量 · " + a.estimate);
    line("tests", "验收 · " + a.test);
    if (a.next) line("next", "下一步 · " + a.next);
  } else {
    line("verified", "复现情况　" + (status[a.reproduction] || "未实测") + " · 证据及技术方案见报告");
    if (a.emergency || a.gap) line("missing", a.emergency ? "紧急问题，请人工接手。" : "待补充 · " + a.gap);
  }
  if (!url || !b) line("ref", p.branch + " · " + a.base.slice(0, 10) + "　仅指定的超级管理员可批准修复。", "caption");
  if (url) {
    c.children.push(
      c.link("review", p.eligible ? "打开方案审核" : "查看排查报告", url, true),
      c.link("issue", "查看 Issue", "https://github.com/" + p.repo + "/issues/" + p.number),
    );
  } else if (edit) {
    model[form.name] = { relation: [], note: "" };
    const field = (id, label, options) =>
      c.node(id, options ? "ChoicePicker" : "TextField", {
        label,
        value: { "@path": "/" + form.name + "/" + id },
        ...(options ? { options } : {}),
      });
    const items = Object.entries(choices)
      .filter(([k]) => (k !== "approve" || p.eligible) && k !== p.decision)
      .map(([value, label]) => ({ value, label }));
    const fields = [
      field("relation", "请选择审核决定（必选）", items),
      field("note", "意见（选填，选择补充信息时会发到群里）"),
    ];
    fields.push(
      c.node("submit", "Button", {
        variant: "primary",
        child: c.text("submitLabel", "提交审核决定"),
        action: { event: { name: form.actions[0] } },
      }),
    );
    c.children.push(c.node(form.name, "Card", { child: c.node("inputs", "Column", { children: fields }) }));
  }
  return c.view();
}
export function planNotice(c, p) {
  const id = savePlan(c.viewStore, {
    source: "confirmation",
    scope: c.bugGovernance.target,
    draft: p.id,
    review: true,
  });
  const view = planView(p, { url: origin + "/v/" + id });
  return { title: view.title, text: saveView(c.stateDir, view) };
}
