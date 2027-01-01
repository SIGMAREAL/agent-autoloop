import { lazy, Suspense, useState, useMemo, Fragment } from "react";
import { marked } from "marked";
import { Button } from "@cloudflare/kumo/components/button";
import { FilterTable } from "../components/table.jsx";
import { safeURL, mediaType } from "./policy.mjs";
const Diagram = lazy(() => import("./diagram.jsx")),
  Code = lazy(() => import("./highlight.jsx"));
function Embed({ src }) {
  const [opened, open] = useState(false);
  const trusted = safeURL(src, "embed");
  if (!trusted)
    return safeURL(src) ? (
      <a target="_blank" href={safeURL(src)} rel="noopener noreferrer">
        在新窗口打开网页 ↗
      </a>
    ) : (
      <code>{src}</code>
    );
  return (
    <div className="embed">
      {opened ? (
        <iframe
          sandbox="allow-scripts"
          src={trusted}
          title="嵌入网页"
          loading="lazy"
          referrerPolicy="no-referrer"
          allowFullScreen
        />
      ) : (
        <Button onClick={() => open(true)}>加载来自 {new URL(src).hostname} 的网页</Button>
      )}{" "}
      <a href={trusted} target="_blank" rel="noopener noreferrer">
        单独打开 ↗
      </a>
    </div>
  );
}
function Picture({ src, alt }) {
  return (
    <a href={src} target="_blank" rel="noopener noreferrer">
      <img loading="lazy" alt={alt} referrerPolicy="no-referrer" src={src} />
    </a>
  );
}
export function Attachments({ files = [] }) {
  if (!files.length) return null;
  return (
    <div className="report-gallery">
      {files.map(({ src, label, type, bytes }) => {
        if (!mediaType(src)) return null;
        const [kind, number] = label.split("-"),
          caption = { test: "模拟复现", original: "用户原图", failed: "失败尝试" }[kind] || "附件";
        return (
          <figure key={src}>
            {type.startsWith("video/") ? (
              <video controls preload="metadata" playsInline src={src} />
            ) : (
              <Picture src={src} alt={caption} />
            )}
            <figcaption>
              {caption} {number} · {Math.ceil(bytes / 1024)} KB{" "}
              <a href={src} download={label + "." + type.split("/")[1]}>
                下载
              </a>
            </figcaption>
          </figure>
        );
      })}
    </div>
  );
}
export function RichText({ text, authorizeExport }) {
  const tokens = useMemo(() => marked.lexer(text || "", { gfm: true, breaks: true }), [text]);
  function render(list) {
    return list.map((t, i) => {
      const inside = () => (t.tokens ? render(t.tokens) : t.text);
      switch (t.type) {
        case "space":
          return null;
        case "heading": {
          const H = "h" + Math.min(5, t.depth + 1);
          return <H key={i}>{inside()}</H>;
        }
        case "paragraph":
          return <p key={i}>{inside()}</p>;
        case "strong":
          return <strong key={i}>{inside()}</strong>;
        case "em":
          return <em key={i}>{inside()}</em>;
        case "del":
          return <del key={i}>{inside()}</del>;
        case "br":
          return <br key={i} />;
        case "hr":
          return <hr key={i} />;
        case "blockquote":
          return <blockquote key={i}>{inside()}</blockquote>;
        case "list": {
          const L = t.ordered ? "ol" : "ul";
          return (
            <L key={i} start={t.ordered ? t.start : undefined}>
              {t.items.map((item, k) => (
                <li key={k}>
                  {item.task && (item.checked ? "☑ " : "☐ ")}
                  {render(item.tokens)}
                </li>
              ))}
            </L>
          );
        }
        case "codespan":
          return <code key={i}>{t.text}</code>;
        case "code": {
          const lang = t.lang?.toLowerCase().trim(),
            src = t.text.trim();
          if (lang === "embed" || lang === "iframe") return <Embed key={i} src={src} />;
          if (lang === "video" && mediaType(src))
            return <video key={i} playsInline controls preload="metadata" src={src} />;
          return (
            <Suspense key={i} fallback={<pre>{t.text}</pre>}>
              {lang === "mermaid" ? (
                <Diagram source={src} />
              ) : lang ? (
                <Code source={t.text} language={lang} />
              ) : (
                <pre>{t.text}</pre>
              )}
            </Suspense>
          );
        }
        case "image": {
          const url = safeURL(t.href, "image");
          if (url) return <Picture key={i} src={url} alt={t.text} />;
          return <span key={i}>{t.text}</span>;
        }
        case "link": {
          const url = safeURL(t.href);
          if (url)
            return (
              <a key={i} href={url} target="_blank" rel="noopener noreferrer">
                {inside()}
              </a>
            );
          return <span key={i}>{inside()}</span>;
        }
        case "table": {
          const names = (cols) => cols.map((x) => x.text);
          return (
            <FilterTable
              key={i}
              headers={names(t.header)}
              data={t.rows.map(names)}
              separators={t.align.map((a) => (a === "right" ? "---:" : a === "center" ? ":---:" : "---"))}
              authorizeExport={authorizeExport}
            />
          );
        }
        default:
          return <Fragment key={i}>{inside() ?? t.raw}</Fragment>;
      }
    });
  }
  return <div className="doc-text prose">{render(tokens)}</div>;
}
