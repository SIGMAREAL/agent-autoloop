import { Pulls } from "./pulls.jsx";
import { chartUnit, measureText } from "./summary.mjs";
import React, { lazy, Suspense } from "react";
import { Meter } from "@cloudflare/kumo/components/meter";
import { timeline } from "@maozai/a2ui";
import { FilterTable } from "./table.jsx";
import { MetricStrip } from "./metric.jsx";
const LazyChart = lazy(() => import("./chart.jsx"));
export function Timeline({ stage }) {
  return (
    <ol className="ui-steps">
      {timeline(stage).map(({ label, mark }) => (
        <li key={label} data-mark={mark}>
          <span aria-hidden>{mark}</span>
          {label}
        </li>
      ))}
    </ol>
  );
}
export function Entity({ children }) {
  return <div className="doc-row ui-entity">{children}</div>;
}
function Comparison({ label, values, funnel }) {
  if (chartUnit(values) === null)
    return (
      <section className="ui-compare">
        <h2>{label}</h2>
        {values.map(({ label, value, unit }, i) => (
          <div className="spread" key={i}>
            <span>{label}</span>
            <b>{measureText(value.toLocaleString(), unit)}</b>
          </div>
        ))}
      </section>
    );
  const max = Math.max(1, ...values.map((v) => Math.abs(v.value)));
  const base = values[0]?.value;
  const rates = funnel && base > 0 && values.every((v, i) => v.value >= 0 && (!i || v.value <= values[i - 1].value));
  return (
    <section className="ui-compare">
      <h2>{label}</h2>
      {values.map(({ label, value, unit }, i) => (
        <div key={i} className="doc-series">
          <span>{label}</span>
          <Meter label={label} value={Math.abs(value)} max={max} showValue={false} />
          <b>{measureText(value.toLocaleString(), unit)}</b>
          {rates && <small title="占首步比例">{Number(((100 * value) / base).toFixed(1))}%</small>}
        </div>
      ))}
    </section>
  );
}
export function VisualBlock({ node: { type, data }, dark, authorizeExport }) {
  switch (type) {
    case "Steps":
      return <Timeline stage={data.stage} />;
    case "DataTable":
      if (data.kind === "pulls") return <Pulls data={data} />;
      return (
        <FilterTable
          headers={data.headers}
          data={data.rows}
          separators={data.align.map((a) => (a === "right" ? "---:" : ":---"))}
          authorizeExport={authorizeExport}
        />
      );
    case "MetricStrip":
      return <MetricStrip items={data.items} dark={dark} />;
    case "Trend": {
      const unit = chartUnit(data.values);
      if (unit === null) return <Comparison label={data.label} values={data.values} />;
      return (
        <Suspense fallback={<p>{data.label}</p>}>
          <LazyChart label={data.label} items={data.values} unit={unit} dark={dark} />
          <details>
            <summary>查看数据</summary>
            <Comparison label={data.label} values={data.values} />
          </details>
        </Suspense>
      );
    }
    case "Funnel":
    case "Ranking":
      return <Comparison label={data.label} values={data.values} funnel={type === "Funnel"} />;
    default:
      throw Error("unsupported_visual");
  }
}
