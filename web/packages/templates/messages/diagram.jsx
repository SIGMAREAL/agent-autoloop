import { useEffect, useRef, useState } from "react";
import mermaid from "mermaid";
import purify from "dompurify";
import { validDiagram } from "./policy.mjs";
mermaid.initialize({
  startOnLoad: false,
  securityLevel: "strict",
  suppressErrorRendering: true,
  theme: "neutral",
  maxEdges: 100,
  flowchart: { htmlLabels: false },
  htmlLabels: false,
});
export default function Diagram({ source }) {
  const ref = useRef(null),
    [failed, setFailed] = useState(false);
  useEffect(() => {
    const node = ref.current;
    let active = true;
    setFailed(false);
    if (!validDiagram(source)) {
      setFailed(true);
      return;
    }
    const key = "chart" + crypto.randomUUID().replaceAll("-", "");
    mermaid
      .render(key, source)
      .then(({ svg }) => {
        if (!active) return;
        const dom = purify.sanitize(svg, {
          USE_PROFILES: { svg: true, svgFilters: true },
          FORBID_TAGS: ["a", "image", "foreignObject", "script", "animate", "set", "use"],
          FORBID_ATTR: ["href", "xlink:href"],
          RETURN_DOM_FRAGMENT: true,
        });
        if (!dom.querySelector("svg")) throw Error("diagram");
        node.replaceChildren(dom);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
      node.replaceChildren();
    };
  }, [source]);
  return (
    <figure className="diagram">
      <div ref={ref} />
      <details open={failed}>
        <summary>{failed ? "图表无法展示，查看源码" : "查看 Mermaid 源码"}</summary>
        <pre>{source}</pre>
      </details>
    </figure>
  );
}
