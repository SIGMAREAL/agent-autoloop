import React, { useState } from "react";
import { Button } from "@cloudflare/kumo/components/button";
import { Table } from "@cloudflare/kumo/components/table";
import { Input } from "@cloudflare/kumo/components/input";
import { Badge } from "@cloudflare/kumo/components/badge";
import { Select } from "@cloudflare/kumo/components/select";
import { LayerCard } from "@cloudflare/kumo/components/layer-card";
import { Header, Share } from "../../../../plugins/feishu-replies/frame.jsx";
import { templateFor } from "../../../../plugins/feishu-replies/design.mjs";
import { splitText } from "../../../../plugins/feishu-replies/tables.mjs";
import { ArticleIcon, GitBranchIcon, ClipboardTextIcon, ChartBarIcon, ArrowUpRightIcon } from "@phosphor-icons/react";
const families = {
  Message: ["助手回答", ArticleIcon],
  Entity: ["开发动态", GitBranchIcon],
  Report: ["数据摘要", ChartBarIcon],
  Form: ["反馈确认", ClipboardTextIcon],
};
function RichText({ text }) {
  const parts = [];
  splitText(text, ({ lines, headers, rows }) => {
    if (lines) {
      parts.push(
        <div key={parts.length}>
          {lines.map((line, k) => {
            const heading = /^#{1,4}\s+(.+)$/.exec(line);
            const bold = (heading?.[1] ?? line)
              .split(/(\*\*[^*\n]+\*\*)/g)
              .map((s, i) => (i % 2 ? <strong key={i}>{s.slice(2, -2)}</strong> : s));
            return heading ? <h2 key={k}>{bold}</h2> : <div key={k}>{line ? bold : <br />}</div>;
          })}
        </div>,
      );
      return;
    }
    parts.push(
      <div key={parts.length} className="scroll">
        <Table>
          <Table.Header>
            <Table.Row>
              {headers.map((h, i) => (
                <Table.Head key={i}>{h}</Table.Head>
              ))}
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {rows.map((r, i) => (
              <Table.Row key={i}>
                {r.map((c, j) => (
                  <Table.Cell key={j}>{c}</Table.Cell>
                ))}
              </Table.Row>
            ))}
          </Table.Body>
        </Table>
      </div>,
    );
  });
  return <div className="doc-text">{parts}</div>;
}
export function Document({ screen, theme, logout, busy, submit }) {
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
          <RichText key={id} text={n.text} />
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
      case "Ranking":
      case "Trend":
        return (
          <div key={id}>
            <strong>{n.data.label}</strong>
            {n.data.values.map(({ label, value }, i) => (
              <p key={i}>
                {label} · {value}
              </p>
            ))}
          </div>
        );
    }
  }
  return (
    <>
      <Header name="助手" theme={theme} logout={logout} actions={<Share />} />
      <main className="canvas document">
        <div className="doc-label">
          <Icon size={20} weight="duotone" />
          {label}
          <Badge variant="secondary">{type === "Form" ? (canAnswer ? "待你确认" : "只读") : "发送时快照"}</Badge>
        </div>
        <h1>{title}</h1>
        <LayerCard className="doc-body">
          {draw(blocks)}
          {error && <p role="alert">{error}</p>}
        </LayerCard>
        <p className="doc-footer">仅限原会话成员查看 · 复制链接不会改变访问权限</p>
      </main>
    </>
  );
}
