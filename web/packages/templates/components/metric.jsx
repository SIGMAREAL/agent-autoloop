import { metrics, unit } from "@maozai/a2ui";
import React from "react";
import { Button } from "@cloudflare/kumo/components/button";
export function chartColor(index, dark) {
  return (dark ? ["#72acf9", "#49cfb3", "#bd9afe", "#edab70"] : ["#2665e6", "#0b9885", "#8057df", "#dd811f"])[index];
}
function Spark({ values, color }) {
  const w = 86,
    h = 30,
    base = Math.max(1, ...values),
    pts = values.map((y, i) => [1 + (84 * i) / Math.max(1, values.length - 1), h - 3 - ((h - 6) * y) / base]);
  const id = React.useId().replace(/:/g, "");
  if (values.length < 2 || values.length > 60) return null;
  return (
    <svg className="spark" viewBox="0 0 86 34" aria-hidden="true">
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity=".2" />
          <stop offset="100%" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      <polygon points={"1,34 " + pts.join(" ") + " 85,34"} fill={"url(#" + id + ")"} />
      <polyline
        fill="none"
        stroke={color}
        strokeWidth="1.55"
        strokeLinejoin="round"
        strokeLinecap="round"
        points={pts.join(" ")}
      />
    </svg>
  );
}

export function MetricStrip({ items, selected, change, dark }) {
  return (
    <div className="metricset" data-count={items.length} style={{ "--count": items.length }}>
      {items.map(({ key, label, value, unit, series }, i) => {
        const color = chartColor(i % 4, dark);
        const body = (
          <span className="metricbox" style={{ "--accent": color }}>
            <span className="metriclabel">{label}</span>
            <span className="metricrow">
              <span>
                <b>{value}</b>
                {unit && <span className="unit">{unit}</span>}
              </span>
              {series && <Spark values={series} color={color} />}
            </span>
          </span>
        );
        return change ? (
          <Button
            key={key}
            variant="ghost"
            data-metric={key}
            aria-pressed={key === selected}
            onClick={() => change({ metric: key })}
            className="metriccell"
          >
            {body}
          </Button>
        ) : (
          <div className="metriccell" key={label}>
            {body}
          </div>
        );
      })}
    </div>
  );
}
export function liveMetrics(m) {
  return m.fields.map((key) => ({
    key,
    label: metrics[key],
    value: m.totals[key],
    unit: unit(key),
    series: m.series[key],
  }));
}
