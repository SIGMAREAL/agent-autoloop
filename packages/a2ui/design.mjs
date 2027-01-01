// Keep persisted ids stable. The template is selected by the producer, never by model-supplied styles.
export const BASIC_CATALOG = "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json";
export const tones = {
  info: ["blue", "link"],
  success: ["green", "success"],
  warning: ["orange", "warning"],
  error: ["red", "danger"],
  muted: ["grey", "subtle"],
};
export const gap = "8px";
export const reportSections = {
  MetricStrip: "指标卡",
  Trend: "每日趋势",
  Ranking: "分组排行",
  Records: "用户明细",
  Notes: "口径说明",
};
export const metrics = {
  registrations: "有效注册",
  newUsers: "开始创建",
  withDrag: "创建成功",
  withoutDrag: "暂未确认",
  registeredCreators: "注册并开始创建",
  activeUsers: "活跃人数",
  interactingUsers: "互动人数",
  signups: "去重注册",
  accounts: "有效账号",
  uses: "用码次数",
  at_creation: "创建时补填",
  unverified: "待核验",
};
export const unit = (k) => (k === "uses" ? "次" : "人");
export const cardModules = {
  reply: ["Steps"],
  assets: ["Gallery"],
  operations: ["MetricStrip", "Trend", "Ranking", "Funnel", "Decision", "DataTable"],
};
export const cardCatalogId = "https://maozai-ops.zhuyuxiang2xpi.workers.dev/catalog/cards/v1";
export const moduleDefinitions = (names, z, DynamicValueSchema) =>
  names.map((name) => ({ name, schema: z.object({ payload: DynamicValueSchema }).strict() }));
export const componentLibraryUrl = "https://maozai-ops.zhuyuxiang2xpi.workers.dev/components";
export const components = {
  Metric: "关键指标",
  Table: "数据表格",
  Chart: "趋势图",
  Funnel: "转化漏斗",
  Entity: "对象信息",
  Gallery: "素材画廊",
  Timeline: "处理进度",
  Form: "交互表单",
  Text: "富文本",
};
export function timeline(stage) {
  const labels = {
    queued: ["已接收", "处理中", "完成"],
    working: ["已接收", "处理中", "完成"],
    done: ["已接收", "已处理", "完成"],
    stopped: ["已接收", "已停止"],
  };
  if (!Object.hasOwn(labels, stage)) throw Error("invalid_stage");
  const progress = { queued: 0, working: 1, done: 3, stopped: 1 }[stage];
  return labels[stage].map((label, i) => ({
    label,
    mark: i < progress ? "✓" : i > progress ? "○" : stage === "stopped" ? "×" : "●",
    line: i === 0 ? "" : i <= Math.max(1, progress) ? "━━" : "──",
  }));
}
export const templates = [
  { name: "Message", label: "消息", preview: ["Timeline", "Text"], ids: ["reply"] },
  { name: "Entity", label: "实体", preview: ["Entity", "Text"], ids: ["github", "pr_list"] },
  {
    name: "Report",
    label: "报表",
    preview: ["Metric", "Table", "Chart", "Funnel"],
    ids: ["operations"],
    modules: [...Object.keys(reportSections), "Journey"],
  },
  { name: "Resource", label: "资源", preview: ["Gallery"], ids: ["assets", "sheet"], modules: ["Library"] },
  {
    name: "Form",
    label: "表单",
    preview: ["Form"],
    ids: ["feedback", "controls"],
    modules: ["InvitationDraft", "InvitationBatch", "AccessMatrix", "ChangePreview", "Notice"],
  },
];
export function templateFor(id) {
  const template = templates.find((t) => t.ids.includes(id));
  if (!template) throw Error("unsupported_a2ui_surface");
  return template;
}
function surface(surfaceId, catalogId, children, nodes, dataModel) {
  templateFor(surfaceId);
  return {
    version: "1.0",
    createSurface: {
      surfaceId,
      catalogId,
      components: [{ id: "root", component: "Column", children }, ...nodes],
      dataModel,
    },
  };
}
export function cardLayout(surfaceId, title, dataModel = {}) {
  const components = [],
    children = [];
  const node = (id, component, props = {}) => {
    components.push({ id, component, ...props });
    return id;
  };
  const text = (id, text, variant = "body") => node(id, "Text", { text, variant });
  const link = (id, label, url, primary = false) => linkNodes(components, id, label, url, primary);
  const view = () => ({ title, messages: [surface(surfaceId, BASIC_CATALOG, children, components, dataModel)] });
  return { node, children, text, link, view };
}
function linkNodes(nodes, id, label, url, primary) {
  const child = id + "_label";
  nodes.push(
    { id: child, component: "Text", text: label },
    {
      id,
      component: "Button",
      child,
      variant: primary ? "primary" : "borderless",
      action: { functionCall: { "@call": "openUrl", args: { url } } },
    },
  );
  return id;
}
export function compose(view, blocks = [], position = 0) {
  if (!blocks.length) return view;
  const s = view.messages[0].createSurface;
  s.catalogId = cardCatalogId;
  const root = s.components.find((n) => n.id === "root");
  for (const { component, payload } of blocks) {
    if (!cardModules[s.surfaceId]?.includes(component) || Object.hasOwn(s.dataModel, component))
      throw Error("invalid_card_block");
    s.dataModel[component] = payload;
    const id = "part_" + component;
    s.components.push({ id, component, payload: { "@path": "/" + component } });
    root.children.splice(position++, 0, id);
  }
  return view;
}
export function messageView(title, answer, progress = false, stage) {
  const c = cardLayout("reply", title, { answer });
  c.children.push(c.text("answer", { "@path": "/answer" }, progress ? "caption" : "body"));
  return compose(c.view(), stage ? [{ component: "Steps", payload: { stage } }] : [], 1);
}
export function withReportLink(view, url) {
  const s = view.messages[0].createSurface;
  s.components
    .find((c) => c.id === "root")
    .children.unshift(linkNodes(s.components, "open_report", "打开实时分析", url, true));
  return view;
}
export function reportView(title, text, url, blocks) {
  const c = cardLayout("operations", title);
  c.children.push(c.text("report", text));
  const view = compose(c.view(), blocks);
  return url ? withReportLink(view, url) : view;
}
export function resourceView(id, title, entries, action, caption, gallery) {
  const c = cardLayout(id, title);
  entries.forEach((item, i) => {
    const key = "entry_" + i;
    c.children.push(
      item.url ? c.link(key, item.label, item.url) : c.text(key, item.label, item.caption ? "caption" : "body"),
    );
  });
  c.children.push(c.link("open", action.label, action.url, true));
  if (caption) c.children.push(c.text("expiry", caption, "caption"));
  return compose(c.view(), gallery ? [{ component: "Gallery", payload: gallery }] : []);
}
export function catalogId(origin, id) {
  return origin + "/catalog/" + id + "/v1";
}
export function pageSurface(origin, id, blocks, data) {
  const { modules } = templateFor(id);
  const nodes = blocks.map((k) => {
    if (!modules?.includes(k)) throw Error("unsupported_a2ui_component");
    return { id: "part_" + k, component: k, payload: { "@path": "/" + k } };
  });
  return surface(
    id,
    catalogId(origin, id),
    nodes.map((n) => n.id),
    nodes,
    Object.fromEntries(blocks.map((k) => [k, data[k]])),
  );
}

export const feedbackForm = {
  name: "ops_bug",
  fields: ["impact", "relation", "note"],
  actions: ["ops_bug_confirm", "ops_bug_cancel"],
};
