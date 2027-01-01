import React, { useState } from "react";
import { Button } from "@cloudflare/kumo/components/button";
import { Input } from "@cloudflare/kumo/components/input";
import { Badge } from "@cloudflare/kumo/components/badge";
import { Select } from "@cloudflare/kumo/components/select";
import { LayerCard } from "@cloudflare/kumo/components/layer-card";
import { Header, Share } from "@maozai/ui";
import { templateFor } from "@maozai/a2ui";
import { RichText } from "./messages/rich-text.jsx";
import { ArticleIcon, GitBranchIcon, ClipboardTextIcon, ChartBarIcon, ArrowUpRightIcon } from "@phosphor-icons/react";
function TrendLine({ points }) {
  const values = points.map((p) => p.value),
    lo = Math.min(...values),
    span = Math.max(...values) - lo;
  const coords = values.map((v, i) => [10 + (i * 580) / (values.length - 1), span ? 94 - (84 * (v - lo)) / span : 52]);
  return (
    <svg viewBox="0 0 600 104" className="doc-trend" aria-hidden="true">
      <polyline fill="none" stroke="currentColor" strokeWidth="3" points={coords.join(" ")} />
      {coords.map(([x, y], i) => (
        <circle key={i} fill="currentColor" cx={x} cy={y} r="4" />
      ))}
    </svg>
  );
}
const families = {
  Message: ["助手回答", ArticleIcon],
  Entity: ["开发动态", GitBranchIcon],
  Report: ["数据摘要", ChartBarIcon],
  Form: ["反馈确认", ClipboardTextIcon],
};
export function Document({ screen, theme, logout, busy, submit, authorizeExport }) {
  const { blocks, title, surface, canAnswer } = screen;
  const type = templateFor(surface.createSurface.surfaceId).name;
  const [label, Icon] = families[type];
  const [answers, set] = useState({}),
    [error, fail] = useState("");
  async function answer(action) {
    fail("");
    try {
      await submit({
        ...(action === "ops_bug_cancel" ? {} : answers),
        choice: action === "ops_bug_confirm" ? "confirm" : "cancel",
      });
    } catch (e) {
      fail(
        e.status === 400
          ? "请检查补充内容，避免填写敏感信息、链接或联系方式。"
          : "暂时无法确认提交结果，请刷新页面核对。",
      );
    }
  }
  async function answerOrder(choice) {
    fail("");
    try {
      await submit({ choice });
    } catch {
      fail("请刷新页面核对当前状态。");
    }
  }
  function draw(n) {
    const { type, id, children } = n;
    const edit = (v) => set((prev) => ({ ...prev, [id]: v || undefined }));
    switch (type) {
      case "Column":
      case "Row":
        return (
          <div key={id} className={type === "Column" ? "doc-stack" : "doc-row"}>
            {children.map(draw)}
          </div>
        );
      case "Text":
        return n.variant === "caption" ? (
          <p className="soft" key={id}>
            {n.text}
          </p>
        ) : (
          <RichText key={id} text={n.text} authorizeExport={screen.live ? authorizeExport : undefined} />
        );
      case "Divider":
        return <hr key={id} />;
      case "Button":
        return n.url ? (
          <a className="doc-link" key={id} href={n.url} target="_blank" rel="noopener noreferrer">
            {n.label}
            <ArrowUpRightIcon size={14} />
          </a>
        ) : (
          <Button
            key={id}
            disabled={busy}
            onClick={() => answer(n.action)}
            variant={n.action === "ops_bug_confirm" ? "primary" : "outline"}
          >
            {n.label}
          </Button>
        );
      case "Image":
        return (
          <span className="doc-avatar" aria-hidden key={id}>
            {n.label
              ?.replace(/^作者：/, "")
              .slice(0, 1)
              .toUpperCase()}
          </span>
        );
      case "Modal":
        return (
          <details key={id}>
            <summary>{n.label}</summary>
            {draw(n.content)}
          </details>
        );
      case "Card":
        return canAnswer ? <section key={id}>{draw(n.content)}</section> : null;
      case "ChoicePicker":
        return (
          <div key={id} className="doc-input">
            <span>{n.label}</span>
            <Select
              aria-label={n.label}
              items={{ none: "未选择", ...Object.fromEntries(n.options.map((o) => [o.value, o.label])) }}
              value={answers[id] || "none"}
              onValueChange={(v) => edit(v === "none" ? undefined : v)}
            />
          </div>
        );
      case "TextField":
        return (
          <label className="doc-input" key={id}>
            {n.label}
            <Input
              aria-label={n.label}
              maxLength={200}
              value={answers[id] || ""}
              onChange={(e) => edit(e.target.value)}
            />
          </label>
        );
      case "MetricStrip":
        return (
          <div className="doc-row" key={id}>
            {n.data.items.map((m) => (
              <div className="doc-count" key={m.label}>
                {m.label}
                <b>
                  {m.value} {m.unit}
                </b>
              </div>
            ))}
          </div>
        );
      case "Funnel":
      case "Ranking":
      case "Trend":
        return (
          <div key={id}>
            <strong>{n.data.label}</strong>
            {n.type === "Trend" && n.data.values.length > 1 && <TrendLine points={n.data.values} />}
            {n.data.values.map(({ label, value }, i) => (
              <div key={i} className="doc-series">
                <span>{label}</span>
                <div className="usage" data-funnel={n.type === "Funnel" || undefined}>
                  <div
                    style={{
                      width:
                        (Math.abs(value) * 100) / Math.max(1, ...n.data.values.map((row) => Math.abs(row.value))) + "%",
                    }}
                  />
                </div>
                <b>
                  {value.toLocaleString()} {n.data.values[i].unit}
                </b>
              </div>
            ))}
          </div>
        );
    }
  }
  return (
    <>
      <Header name="助手" theme={theme} logout={logout} actions={<Share />} />
      <main className="canvas document" data-live={screen.live || undefined}>
        <div className="doc-label">
          <Icon size={20} weight="duotone" />
          {label}
          <Badge variant="secondary">
            {screen.order
              ? "开发任务"
              : screen.live
                ? "实时资料"
                : type === "Form"
                  ? canAnswer
                    ? "待你确认"
                    : "只读"
                  : "发送时快照"}
          </Badge>
        </div>
        <h1>{title}</h1>
        <LayerCard className="doc-body">
          {draw(blocks)}
          {screen.order && (
            <>
              <details>
                <summary>查看代码改动</summary>
                <pre style={{ overflow: "auto", maxHeight: "50vh", whiteSpace: "pre" }}>{screen.order.diff}</pre>
              </details>
              <div className="doc-row">
                {screen.order.choice && (
                  <Button variant="primary" disabled={busy} onClick={() => answerOrder(screen.order.choice)}>
                    {screen.order.choice === "approve"
                      ? screen.order.automatic
                        ? "批准验证通过后上线"
                        : "批准提交审查"
                      : "核对后重试"}
                  </Button>
                )}
                {screen.order.cancel && (
                  <Button variant="outline" disabled={busy} onClick={() => answerOrder("cancel")}>
                    取消
                  </Button>
                )}
              </div>
            </>
          )}
          {error && <p role="alert">{error}</p>}
        </LayerCard>
        <p className="doc-footer">仅限原会话成员查看 · 复制链接不会改变访问权限</p>
      </main>
    </>
  );
}
