import { measureText } from "./summary.mjs";
import { useMemo, useState } from "react";
import { Chart } from "@cloudflare/kumo/components/chart";
import { Tabs } from "@cloudflare/kumo/components/tabs";
import { ChartBarIcon, ChartLineIcon } from "@phosphor-icons/react";
import { chartColor } from "./metric.jsx";
import * as echarts from "echarts/core";
import { LineChart, BarChart } from "echarts/charts";
import { GridComponent, TooltipComponent } from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";
echarts.use([GridComponent, TooltipComponent, LineChart, BarChart, CanvasRenderer]);

const chartTabs = [
  {
    value: "line",
    label: (
      <span className="flexor" aria-label="折线图" title="折线图">
        <ChartLineIcon size={17} />
      </span>
    ),
  },
  {
    value: "bar",
    label: (
      <span className="flexor" aria-label="柱状图" title="柱状图">
        <ChartBarIcon size={17} />
      </span>
    ),
  },
];
export default function Series({ label, items, unit, mode: controlled, setMode, dark, color = chartColor(0, dark) }) {
  const [local, choose] = useState("line");
  const mode = controlled ?? local;
  const opts = useMemo(() => {
    const xs = items.map((x) => x.label),
      ys = items.map((x) => x.value),
      bar = mode === "bar" || xs.length === 1;
    const text = dark ? "#acb4c0" : "#667182",
      line = dark ? "#30343c" : "#e7eaf0";
    return {
      animation: false,
      backgroundColor: "transparent",
      color: [color],
      grid: { left: 6, right: 20, top: 16, bottom: 5, containLabel: true },
      tooltip: {
        trigger: "axis",
        renderMode: "richText",
        confine: true,
        valueFormatter: (v) => measureText(v, unit),
        axisPointer: { type: bar ? "shadow" : "line", lineStyle: { color } },
      },
      xAxis: {
        type: "category",
        boundaryGap: bar,
        axisLine: { show: false },
        axisTick: { show: false },
        data: xs,
        axisLabel: { margin: 12, color: text, hideOverlap: true, fontSize: 11, width: 62, overflow: "truncate" },
      },
      yAxis: {
        type: "value",
        minInterval: ys.every(Number.isInteger) ? 1 : undefined,
        min: Math.min(0, ...ys),
        max: Math.max(...ys, 0) === 0 ? 1 : undefined,
        splitNumber: 4,
        axisLabel: { margin: 12, fontSize: 11, color: text },
        splitLine: { lineStyle: { type: "dashed", color: line } },
      },
      series: [
        {
          name: label,
          data: ys,
          type: bar ? "bar" : "line",
          barMaxWidth: 38,
          itemStyle: { color, borderRadius: bar ? [4, 4, 0, 0] : 0 },
          lineStyle: { width: 2.25, color },
          smooth: 0.16,
          smoothMonotone: "x",
          showSymbol: xs.length <= 31,
          symbol: "emptyCircle",
          symbolSize: 5.5,
          areaStyle: bar
            ? undefined
            : {
                opacity: 1,
                color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
                  { offset: 0, color: color + "33" },
                  { offset: 1, color: color + "02" },
                ]),
              },
        },
      ],
    };
  }, [items, label, unit, mode, dark, color]);
  return (
    <div className="series">
      <div className="spread chartTitle">
        <h2>
          {label}
          {unit && <span className="smallunit">（{unit}）</span>}
        </h2>
        {items.length > 1 && (
          <Tabs size="sm" tabs={chartTabs} aria-label="图表样式" value={mode} onValueChange={setMode ?? choose} />
        )}
      </div>
      <Chart
        echarts={echarts}
        options={opts}
        optionUpdateBehavior={{ notMerge: true }}
        isDarkMode={dark}
        height={205}
      />
    </div>
  );
}
