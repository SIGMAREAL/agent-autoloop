import { useState, useEffect } from "react";
import { Badge } from "@cloudflare/kumo/components/badge";
import { Button } from "@cloudflare/kumo/components/button";
import { LayerCard } from "@cloudflare/kumo/components/layer-card";
import {
  ChartBarIcon,
  ChatCircleTextIcon,
  GitBranchIcon,
  ImagesIcon,
  SlidersHorizontalIcon,
} from "@phosphor-icons/react";
import { Header, useTheme, brandIcon } from "@maozai/ui";
import {
  templates,
  components,
  installDesign,
  compose,
  cardLayout,
  messageView,
  githubView,
  pageResolver,
  pageSurface,
} from "@maozai/a2ui";
import { resolveDocument } from "@maozai/a2ui/document";
import { Document } from "../document.jsx";
import { Gallery, Viewer } from "../assets/cards.jsx";
import { InvitationDraft } from "../controls.jsx";
import { VisualBlock } from "./blocks.jsx";

async function documentOf({ title, messages: [surface] }) {
  return { title, surface, blocks: await resolveDocument({ title, surface }) };
}
async function examplePage(id, key, payload) {
  const base = "https://example.com";
  return (await pageResolver(base, id)(pageSurface(base, id, [key], { [key]: payload })))[key];
}
function exampleIcons() {
  return [
    ["海蓝", "2266ef"],
    ["松绿", "008479"],
    ["紫藤", "7056cc"],
  ].map(([name, color]) => {
    const url = brandIcon.replace("2266ef", color).replace("1948a6", color);
    return {
      name: "猫在 · " + name + ".svg",
      url: url + "#icon",
      kind: "image",
      ext: "SVG",
      size: decodeURIComponent(url.split(",")[1]).length,
      directory: "图标",
    };
  });
}
export async function examples() {
  const items = ["注册人数", "开始创建", "创建成功"].map((label, i) => ({
    label,
    value: [120, 96, 72][i],
    unit: "人",
  }));
  const report = compose(cardLayout("operations", "渠道转化").view(), [
    { component: "MetricStrip", payload: { items } },
    {
      component: "Trend",
      payload: {
        type: "line",
        label: "近 7 天注册趋势",
        values: [52, 78, 63, 91, 86, 108, 120].map((value, i) => ({ label: "06/0" + (i + 1), value, unit: "人" })),
      },
    },
    { component: "Funnel", payload: { type: "funnel", label: "注册到创建成功", values: items } },
    {
      component: "DataTable",
      payload: {
        headers: ["渠道", ...items.map((x) => x.label)],
        align: ["left", "right", "right", "right"],
        rows: [
          ["官网", "76", "64", "50"],
          ["应用商店", "36", "28", "20"],
          ["其他", "8", "4", "2"],
          ["合计", ...items.map((x) => String(x.value))],
        ],
      },
    },
  ]);
  return {
    Report: (await documentOf(report)).blocks.children,
    Message: await documentOf(
      messageView("处理进度", "**周报已整理好**\n已按渠道汇总本周新增用户，表格中可以筛选和导出。", false, "done"),
    ),
    Entity: await documentOf(
      githubView({
        title: "开发动态",
        items: [
          {
            title: "组件库 · 新增移动端预览",
            author: "Mao",
            status: "已合并",
            avatarUrl: brandIcon,
            dates: "6 月 7 日 14:20",
            detail: "在手机上也能筛选和查看完整表格。",
            linkLabel: "查看项目",
            url: "https://github.com/petwins-org/agent-autoloop/pulls",
          },
        ],
      }),
    ),
    Form: await examplePage("controls", "InvitationDraft", {
      prefix: "DEMO",
      count: 5,
      maxUses: 2,
      batchLabel: "校园体验日",
    }),
    Resource: await examplePage("assets", "Library", { files: exampleIcons() }),
  };
}
function SampleForm({ draft }) {
  const [sample, set] = useState();
  return (
    <div className="desk">
      <InvitationDraft
        draft={sample ?? draft}
        meta={{ rehearsal: true, status: sample ? "sample" : "draft" }}
        submit={(_, data) => set(data)}
      />
    </div>
  );
}
function SampleGallery({ files }) {
  const [index, open] = useState(null),
    [selection, select] = useState(new Set());
  const toggle = (file) =>
    select((old) => {
      const next = new Set(old);
      if (next.has(file)) next.delete(file);
      else next.add(file);
      return next;
    });
  return (
    <LayerCard className="show-media">
      <Gallery {...{ files, selection, toggle, open }} view="tiles" />
      {index !== null && <Viewer {...{ files, index, open }} />}
    </LayerCard>
  );
}
const icons = {
  Report: ChartBarIcon,
  Message: ChatCircleTextIcon,
  Entity: GitBranchIcon,
  Resource: ImagesIcon,
  Form: SlidersHorizontalIcon,
};
function Preview({ name, data, theme }) {
  switch (name) {
    case "Message":
    case "Entity":
      return <Document embedded theme={theme} screen={data} />;
    case "Resource":
      return <SampleGallery files={data.files} />;
    case "Form":
      return <SampleForm draft={data} />;
    case "Report":
      return (
        <div className="show-report">
          {data.map((node) => (
            <LayerCard key={node.id} data-kind={node.type}>
              {node.type === "DataTable" && <h2>渠道明细</h2>}
              <VisualBlock node={node} dark={theme.dark} />
            </LayerCard>
          ))}
        </div>
      );
  }
}
function Library({ samples }) {
  const theme = useTheme();
  const [name, choose] = useState("Report");
  const current = templates.find((t) => t.name === name);
  useEffect(() => installDesign(current.ids[0]), [current]);
  return (
    <>
      <Header name="助手" theme={theme} actions={<Badge variant="secondary">示例数据</Badge>} />
      <main className="canvas showcase">
        <header>
          <h1>组件库</h1>
          <span>
            {templates.length} 套基础模板 · {Object.keys(components).length} 个组件
          </span>
        </header>
        <nav aria-label="模板">
          {[...templates]
            .sort((a, b) => Number(b.name === "Report") - Number(a.name === "Report"))
            .map((t) => {
              const Icon = icons[t.name];
              return (
                <Button
                  key={t.name}
                  variant={t.name === name ? "primary" : "ghost"}
                  aria-pressed={t.name === name}
                  onClick={() => choose(t.name)}
                >
                  <Icon size={18} weight="duotone" />
                  {t.label}
                </Button>
              );
            })}
        </nav>
        <div className="show-parts">
          <strong>{current.label}模板</strong>
          {current.preview.map((k) => (
            <span key={k}>{components[k]}</span>
          ))}
        </div>
        <Preview key={name} name={name} data={samples[name]} theme={theme} />
      </main>
    </>
  );
}
export async function library() {
  return <Library samples={await examples()} />;
}
