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
const templates = [
  { name: "Message", ids: ["reply"] },
  { name: "Entity", ids: ["github", "pr_list"] },
  { name: "Report", ids: ["operations"], modules: [...Object.keys(reportSections), "Journey"] },
  { name: "Resource", ids: ["assets", "sheet"], modules: ["Library"] },
  { name: "Form", ids: ["feedback"] },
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
export function messageView(title, answer, progress = false) {
  const c = cardLayout("reply", title, { answer });
  c.children.push(c.text("answer", { "@path": "/answer" }, progress ? "caption" : "body"));
  return c.view();
}
export function withReportLink(view, url) {
  const s = view.messages[0].createSurface;
  s.components
    .find((c) => c.id === "root")
    .children.unshift(linkNodes(s.components, "open_report", "打开实时分析", url, true));
  return view;
}
export function reportView(title, text, url) {
  const c = cardLayout("operations", title);
  c.children.push(c.text("report", text));
  return url ? withReportLink(c.view(), url) : c.view();
}
export function resourceView(id, title, entries, action, caption) {
  const c = cardLayout(id, title);
  entries.forEach((item, i) => {
    const key = "entry_" + i;
    c.children.push(
      item.url ? c.link(key, item.label, item.url) : c.text(key, item.label, item.caption ? "caption" : "body"),
    );
  });
  c.children.push(c.link("open", action.label, action.url, true));
  if (caption) c.children.push(c.text("expiry", caption, "caption"));
  return c.view();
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
