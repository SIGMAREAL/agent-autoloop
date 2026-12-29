import React, { useEffect, useState, useMemo, useRef } from "react";
import { Journey } from "./journey.jsx";
import { createRoot } from "react-dom/client";
import { brandIcon } from "../../maozai-assets/gallery/brand.mjs";
import { LayerCard } from "@cloudflare/kumo/components/layer-card";
import { Button } from "@cloudflare/kumo/components/button";
import { Table } from "@cloudflare/kumo/components/table";
import { Select } from "@cloudflare/kumo/components/select";
import { Dialog } from "@cloudflare/kumo/components/dialog";
import { Chart } from "@cloudflare/kumo/components/chart";
import { Badge } from "@cloudflare/kumo/components/badge";
import { Input } from "@cloudflare/kumo/components/input";
import { Switch } from "@cloudflare/kumo/components/switch";
import { Meter } from "@cloudflare/kumo/components/meter";
import { Tabs } from "@cloudflare/kumo/components/tabs";
import { Collapsible } from "@cloudflare/kumo/components/collapsible";
import {
  CalendarBlankIcon,
  BookmarksSimpleIcon,
  GraduationCapIcon,
  UsersIcon,
  DownloadSimpleIcon,
  BookmarkSimpleIcon,
  ChartBarIcon,
  ChartLineIcon,
  CodeIcon,
  XIcon,
  CheckIcon,
  ArrowDownIcon,
  CaretRightIcon,
  CaretLeftIcon,
  MagnifyingGlassIcon,
  SlidersHorizontalIcon,
  SunIcon,
  MoonIcon,
  SparkleIcon,
  InfoIcon,
  ArrowUpRightIcon,
  TableIcon,
  RowsIcon,
  UserPlusIcon,
  TicketIcon,
  ListMagnifyingGlassIcon,
  ClockIcon,
  PlusIcon,
  ArrowCounterClockwiseIcon,
  TrashIcon,
} from "@phosphor-icons/react";
import * as echarts from "echarts/core";
import { LineChart, BarChart } from "echarts/charts";
import { GridComponent, TooltipComponent } from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";
echarts.use([GridComponent, TooltipComponent, LineChart, BarChart, CanvasRenderer]);

import {
  Catalog,
  MessageProcessor,
  NodeResolver,
  getValue,
  ResolvedBinding,
  basicCatalog,
  DynamicValueSchema,
} from "@a2ui/web_core/v1_0";
import { z } from "zod";
export const modules = {
  MetricStrip: "指标卡",
  Trend: "每日趋势",
  Ranking: "分组排行",
  Records: "用户明细",
  Notes: "口径说明",
};
const catalog = new Catalog(
  location.origin + "/catalog/operations/v1",
  "1.0",
  [
    basicCatalog.components.get("Column"),
    ...["Journey", ...Object.keys(modules)].map((name) => ({
      name,
      schema: z.object({ payload: DynamicValueSchema }).strict(),
    })),
  ],
  [],
);
export const labels = { school: "学校", day: "日期", system: "系统版本", channel: "下载渠道" };
const channels = labels;
const metrics = {
  registrations: "有效注册",
  newUsers: "创建人数",
  withDrag: "已有拖拽",
  withoutDrag: "尚无拖拽",
  registeredCreators: "注册并创建",
  activeUsers: "活跃人数",
  interactingUsers: "互动人数",
  signups: "去重注册",
  accounts: "有效账号",
  uses: "用码次数",
  at_creation: "创建时补填",
  unverified: "待核验",
};
const unit = (k) => (k === "uses" ? "次" : "人");
const choices = ["高校推广", "用户激活", "下载渠道"],
  icons = [GraduationCapIcon, UsersIcon, DownloadSimpleIcon];
const tabs = choices.map((label, i) => {
  const Icon = icons[i];
  return {
    value: String(i),
    label: (
      <span className="flexor">
        <Icon size={17} />
        {label}
      </span>
    ),
  };
});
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
function chartColor(index, dark) {
  return (dark ? ["#72acf9", "#49cfb3", "#bd9afe", "#edab70"] : ["#2665e6", "#0b9885", "#8057df", "#dd811f"])[index];
}
async function resolve(spec) {
  const p = new MessageProcessor([catalog], undefined, { version: "v1.0" });
  let r;
  try {
    await p.processMessages([spec]);
    r = new NodeResolver(p.model.getSurface("operations"));
    const root = getValue(r.rootNode);
    if (root.type !== "Column" || root.state !== "resolved") throw Error("Unexpected A2UI root");
    const resolved = getValue(root.props).children.map((c) => {
      if (c.state !== "resolved") throw Error("Unresolved component");
      const x = getValue(c.props).payload;
      const data = x instanceof ResolvedBinding ? x.value : x;
      if (!data || data["@path"]) throw Error("Missing A2UI data");
      return [c.type, data];
    });
    return { spec, blocks: Object.fromEntries(resolved) };
  } finally {
    r?.dispose();
    p.dispose();
  }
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
function Strip({ m, change, dark }) {
  return (
    <div className="metricset">
      {m.fields.map((k, i) => (
        <Button
          key={k}
          variant="ghost"
          data-metric={k}
          aria-pressed={k === m.metric}
          onClick={() => change({ metric: k })}
          className="metriccell"
        >
          <span className="metricbox">
            <span className="metriclabel">{metrics[k]}</span>
            <span className="metricrow">
              <span>
                <b>{m.totals[k]}</b>
                <span className="unit">{unit(k)}</span>
              </span>
              <Spark values={m.series[k]} color={chartColor(i, dark)} />
            </span>
          </span>
        </Button>
      ))}
    </div>
  );
}
function Series({ trend, mode, setMode, dark, color }) {
  const opts = useMemo(() => {
    const xs = trend.chart.map((x) => x.date.slice(5).replace("-", "/")),
      ys = trend.chart.map((x) => x.total),
      bar = mode === "bar" || xs.length === 1;
    const text = dark ? "#acb4c0" : "#667182",
      line = dark ? "#30343c" : "#e7eaf0";
    return {
      animation: false,
      backgroundColor: "transparent",
      color: [color],
      grid: { left: 32, right: 22, top: 13, bottom: 26 },
      tooltip: {
        trigger: "axis",
        renderMode: "richText",
        confine: true,
        valueFormatter: (v) => v + " " + unit(trend.metric),
        axisPointer: { type: bar ? "shadow" : "line", lineStyle: { color } },
      },
      xAxis: {
        type: "category",
        boundaryGap: bar,
        axisLine: { show: false },
        axisTick: { show: false },
        data: xs,
        axisLabel: { margin: 12, color: text, hideOverlap: true, fontSize: 11 },
      },
      yAxis: {
        type: "value",
        minInterval: 1,
        min: 0,
        max: Math.max(...ys, 0) === 0 ? 1 : undefined,
        splitNumber: 4,
        axisLabel: { margin: 12, fontSize: 11, color: text },
        splitLine: { lineStyle: { type: "dashed", color: line } },
      },
      series: [
        {
          name: metrics[trend.metric],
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
  }, [trend, mode, dark, color]);
  return (
    <div className="series">
      <div className="spread chartTitle">
        <h2>
          每日{metrics[trend.metric]}
          <span className="smallunit">（{unit(trend.metric)}）</span>
        </h2>
        {trend.chart.length > 1 && (
          <Tabs size="sm" tabs={chartTabs} aria-label="图表样式" value={mode} onValueChange={setMode} />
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
function Ranking({ data, drill, change, groups }) {
  const { ranking, fields, group, metric } = data;
  const [filter, setFilter] = useState("");
  const view = ranking.filter((v) => v.key.toLowerCase().includes(filter.trim().toLowerCase()));
  const max = Math.max(1, ...ranking.map((v) => v[metric]));
  return (
    <LayerCard className="sheet">
      <div className="spread sheethead">
        <div className="flexor">
          <h2>{channels[group]}排名</h2>
          <Badge variant="secondary">{view.length}</Badge>
        </div>
        <div className="flexor searchtools">
          <div className="search">
            <MagnifyingGlassIcon size={15} />
            <Input
              type="search"
              aria-label="搜索分组"
              placeholder={"搜索" + channels[group]}
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
          </div>
          <Select
            aria-label="切换分组"
            value={group}
            onValueChange={(group) => change({ group })}
            items={Object.fromEntries(Object.keys(groups).map((k) => [k, "按" + labels[k]]))}
          />
        </div>
      </div>
      <div className="scroll">
        <Table aria-label="分组排名">
          <Table.Header>
            <Table.Row>
              <Table.Head sticky="left">{labels[group]}</Table.Head>
              {fields.map((k, i) => (
                <Table.Head key={k} className={i === 0 ? "em" : ""}>
                  <Button variant="ghost" size="sm" onClick={() => change({ metric: k })}>
                    {metrics[k]}
                    {!i && <ArrowDownIcon size={13} />}
                  </Button>
                </Table.Head>
              ))}
              <Table.Head>
                <span className="visuallyHidden">查看明细</span>
              </Table.Head>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {view.map((r) => (
              <Table.Row
                key={r.key}
                data-group={r.key}
                onClick={drill ? () => drill(r.key) : undefined}
                style={{ cursor: drill ? "pointer" : "default" }}
              >
                <Table.Cell sticky="left">
                  <Button
                    variant="ghost"
                    className="namebtn"
                    disabled={!drill}
                    aria-label={drill ? "查看" + r.key + "明细" : r.key}
                  >
                    <span className="rank">{ranking.indexOf(r) + 1}</span>
                    {r.key}
                  </Button>
                </Table.Cell>
                {fields.map((k, j) => (
                  <Table.Cell key={k}>
                    {j ? (
                      <span className="num">{r[k]}</span>
                    ) : (
                      <div className="measure">
                        <Meter label={r.key + "的" + metrics[k]} value={r[k]} max={max} showValue={false} />
                        <strong>{r[k]}</strong>
                      </div>
                    )}
                  </Table.Cell>
                ))}
                <Table.Cell>{drill && <CaretRightIcon size={15} className="soft" />}</Table.Cell>
              </Table.Row>
            ))}
          </Table.Body>
        </Table>
      </div>
      {!view.length && <p className="placeholder">没有符合条件的{channels[group]}。请换一个关键词。</p>}
    </LayerCard>
  );
}
function Records({ data }) {
  const [index, setIndex] = useState(0),
    { records: list, metric } = data,
    limit = 8,
    n = Math.max(1, Math.ceil(list.length / limit)),
    i = Math.min(index, n - 1);
  return (
    <LayerCard className="sheet" id="records">
      <div className="spread sheethead">
        <div className="flexor">
          <h2>{metrics[metric]}明细</h2>
          <Badge variant="secondary">{list.length} 条记录</Badge>
        </div>
        {n > 1 && (
          <div className="flexor soft">
            <Button
              shape="square"
              aria-label="上一页"
              variant="outline"
              size="sm"
              disabled={!i}
              onClick={() => setIndex(i - 1)}
            >
              <CaretLeftIcon />
            </Button>
            {i + 1} / {n}
            <Button
              shape="square"
              aria-label="下一页"
              variant="outline"
              size="sm"
              disabled={i + 1 === n}
              onClick={() => setIndex(i + 1)}
            >
              <CaretRightIcon />
            </Button>
          </div>
        )}
      </div>
      {!list.length ? (
        <div className="placeholder">当前条件下没有匹配的账号</div>
      ) : (
        <div className="scroll">
          <Table aria-label="账号明细">
            <Table.Header>
              <Table.Row>
                {data.headers.map((v, i) => (
                  <Table.Head key={v} sticky={i === 0 ? "left" : undefined}>
                    {v}
                  </Table.Head>
                ))}
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {list.slice(i * limit, (i + 1) * limit).map((r, i) => (
                <Table.Row key={i}>
                  {r.map((x, j) => (
                    <Table.Cell key={j} sticky={j === 0 ? "left" : undefined}>
                      {x ?? "未上报"}
                    </Table.Cell>
                  ))}
                </Table.Row>
              ))}
            </Table.Body>
          </Table>
        </div>
      )}
    </LayerCard>
  );
}
function Notes({ data }) {
  return (
    <LayerCard className="definition">
      <Collapsible title="统计口径">
        <div className="explain">{data.note}</div>
      </Collapsible>
    </LayerCard>
  );
}

const blockIcons = [RowsIcon, ChartLineIcon, TableIcon, ListMagnifyingGlassIcon, InfoIcon];
function Panel({ open, onClose, title, children }) {
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
    >
      <Dialog className="popup">
        <div className="spread">
          <Dialog.Title className="dialogtitle">{title}</Dialog.Title>
          <Button shape="square" variant="ghost" aria-label="关闭" onClick={onClose}>
            <XIcon size={18} />
          </Button>
        </div>
        {children}
      </Dialog>
    </Dialog.Root>
  );
}

const id = location.pathname.split("/").pop(),
  storageKey = "maozai-live-v1";
const pick = () => {
  try {
    return JSON.parse(localStorage.getItem(storageKey) || "[]")
      .filter((x) => /^[a-f0-9]{64}$/.test(x.id) && typeof x.label === "string")
      .slice(0, 30);
  } catch {
    return [];
  }
};
async function request(op, edits) {
  const res = await fetch("/api", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, op, edits }),
    cache: "no-store",
    signal: AbortSignal.timeout(60000),
  });
  if (!res.ok) throw Object.assign(Error("request failed"), { status: res.status });
  if (res.status === 202) return null;
  return res.json();
}
const layoutFields = ({ metric, group, blocks, chart, where }) => ({ metric, group, blocks, chart, where });
const titles = { school: "高校推广分析", channel: "下载渠道分析", system: "系统版本分析", day: "每日运营分析" };
const invite = ["signups", "accounts", "uses", "at_creation", "unverified"],
  drag = ["newUsers", "withDrag", "withoutDrag"];
const subset = (obj, keys) => Object.fromEntries(keys.map((k) => [k, obj[k]]));
function App() {
  const [screen, show] = useState(null),
    [error, fail] = useState(null),
    [login, setLogin] = useState(null),
    [busy, setBusy] = useState(false),
    [dark, setDark] = useState(false),
    [saved, setSaved] = useState(pick),
    [panel, setPanel] = useState(""),
    [toast, notify] = useState(""),
    [spec, setSpec] = useState(false);
  const seq = useRef(0),
    last = useRef({}),
    timer = useRef(),
    scroll = useRef(false);
  function close() {
    setPanel("");
    setSpec(false);
  }
  function problem(err) {
    fail(err.status || 503);
    show(null);
    setLogin(null);
    close();
    clearTimeout(timer.current);
  }
  async function load(edits = last.current, drill = false) {
    const n = ++seq.current;
    setBusy(true);
    try {
      const data = await request("view", edits);
      if (seq.current !== n) return;
      const { blocks } = await resolve(data.surface);
      if (seq.current !== n) return;
      last.current = edits;
      fail(null);
      setLogin(null);
      scroll.current = drill;
      show({ ...data, blocks });
    } catch (e) {
      if (n === seq.current) problem(e);
    } finally {
      if (n === seq.current) setBusy(false);
    }
  }
  useEffect(() => {
    load();
    const tick = () => {
      if (!document.hidden && screenReady()) load();
    };
    const screenReady = () => document.querySelector("main.canvas") && !document.querySelector(".loading");
    const iv = setInterval(tick, 120000);
    const hide = () => {
      if (document.hidden) return;
      if (screenReady()) load();
    };
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pageshow", (e) => {
      if (e.persisted) load();
    });
    return () => {
      clearInterval(iv);
      clearTimeout(timer.current);
      document.removeEventListener("visibilitychange", hide);
    };
  }, []);
  useEffect(() => {
    if (scroll.current) {
      document.getElementById("records")?.scrollIntoView({ behavior: "smooth", block: "start" });
      scroll.current = false;
    }
  }, [screen]);
  useEffect(() => {
    document.documentElement.dataset.mode = dark ? "dark" : "light";
  }, [dark]);
  useEffect(() => {
    if (toast) {
      const t = setTimeout(() => notify(""), 3000);
      return () => clearTimeout(t);
    }
  }, [toast]);
  async function begin() {
    setBusy(true);
    try {
      const x = await request("start");
      setLogin(x);
      const poll = async () => {
        try {
          const ok = await request("poll");
          if (ok) await load();
          else timer.current = setTimeout(poll, x.interval);
        } catch (e) {
          problem(e);
        }
      };
      timer.current = setTimeout(poll, x.interval);
    } catch (e) {
      problem(e);
    } finally {
      setBusy(false);
    }
  }
  async function logout() {
    seq.current++;
    show(null);
    fail(460);
    close();
    setBusy(true);
    try {
      await request("logout");
      fail(401);
    } catch {
      fail(461);
    } finally {
      setBusy(false);
    }
  }
  const brand = (
    <div className="brand">
      <img src={brandIcon} width="31" height="31" alt="" />
      猫在运营
    </div>
  );
  if (!screen) {
    const sign = [401, 403, 410].includes(error);
    const info = {
      460: "正在退出飞书登录…",
      461: "无法确认服务端已退出，请联网后重试。",
      401: "首次查看请使用牧神午后的飞书账号确认身份。授权后回到此页即可。",
      403: "当前身份无权查看。请确认你是原群成员，私聊视图仅限本人访问。",
      410: "本次飞书验证已失效，请重新登录。",
      404: "请从猫在助手的原消息重新打开。",
      429: "查询较多，请稍后重试。",
      400: "当前筛选不可用，请恢复原视图。",
      413: "返回明细过多，请缩短查询范围。",
    };
    return (
      <div className="login-wrap">
        <LayerCard className="login">
          {brand}
          <div>
            <h1>
              {!error
                ? "正在读取最新数据"
                : login
                  ? "请在飞书确认登录"
                  : error === 403
                    ? "没有查看权限"
                    : sign
                      ? "登录后查看"
                      : error === 404
                        ? "未找到视图"
                        : "暂时无法加载"}
            </h1>
            <p>
              {login
                ? "仅授权你本人发起的登录。请核对以下验证码，确认后回到此页。"
                : info[error] || (error ? "数据源暂不可用，请稍后刷新。" : "正在核验飞书身份和访问权限。")}
            </p>
          </div>
          {login ? (
            <>
              <div className="pollCode">{login.code}</div>
              <a href={login.url} target="_blank" rel="noopener noreferrer">
                前往飞书验证 ↗
              </a>
              <p className="copy">正在等待确认 · 请保留本页面</p>
            </>
          ) : sign ? (
            <Button variant="primary" disabled={busy} onClick={begin}>
              {error === 403 ? "切换飞书账号" : "使用飞书登录"}
            </Button>
          ) : error ? (
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => (error >= 460 && error <= 461 ? logout() : load({}))}
            >
              {error === 460 || error === 461 ? "重新退出" : "重新加载原视图"}
            </Button>
          ) : null}
        </LayerCard>
      </div>
    );
  }
  const { layout: s, blocks: b, asOf, range } = screen;
  if (b.Journey && !b.Journey.flows) return <main className="canvas jr-empty">引导看板正在更新，请稍后刷新。</main>;
  if (b.Journey)
    return (
      <Journey
        data={b.Journey}
        initialTab={s.onboardingView}
        {...{ brand, dark, setDark, logout, asOf, range, busy }}
        days={s.period.days}
        refresh={load}
        save={async (onboardingView) => {
          const { id } = await request("save", { ...last.current, onboardingView });
          const url = location.origin + "/v/" + id;
          return url;
        }}
      />
    );
  const school = s.source === "invitations",
    isInvite = invite.includes(s.metric);
  const choicesForGroup = isInvite
    ? { school: "学校", day: "日期" }
    : !drag.includes(s.metric)
      ? { day: "日期" }
      : s.detail
        ? { channel: "渠道", system: "系统", day: "日期" }
        : { channel: "渠道", day: "日期" };
  const filtered = Object.entries(s.where || {});
  const chosen = school
    ? invite.concat(drag)
    : drag.concat("registrations", "registeredCreators", "activeUsers", "interactingUsers");
  const fields = subset(metrics, chosen);
  const opts = layoutFields(s);
  const windowArgs = last.current.days ? { days: last.current.days } : {};
  function change(patch, jump = false) {
    const v = { ...opts, ...patch, where: { ...opts.where, ...patch.where } };
    if (patch.where) v.where = patch.where;
    if (patch.metric) {
      if (invite.includes(v.metric)) {
        v.group = "school";
        v.where = v.where.school ? { school: v.where.school } : {};
      } else if (!drag.includes(v.metric)) {
        v.group = "day";
        v.where = {};
      } else if (v.group === "school") v.group = "channel";
    }
    if (patch.group === "school") {
      v.metric = invite.includes(v.metric) ? v.metric : "signups";
      v.where = v.where.school ? { school: v.where.school } : {};
    }
    if (patch.group === "channel" || patch.group === "system") {
      if (!drag.includes(v.metric)) return;
      delete v.where[patch.group];
    }
    if (!drag.includes(v.metric) && !invite.includes(v.metric)) v.group = "day";
    load({ ...windowArgs, ...v }, jump);
  }
  const showRecords = (patch = {}) =>
    change({ ...patch, blocks: [...new Set([...s.blocks, ...(s.detail ? ["Records"] : []), "Notes"])] }, s.detail);
  function drill(key) {
    showRecords({ where: { ...s.where, [s.group]: key } });
  }
  function follow(i) {
    if (i === 0)
      change({
        metric: drag.includes(s.metric) ? s.metric : "newUsers",
        group: "channel",
        blocks: [...new Set([...s.blocks, "Ranking"])],
      });
    if (i === 1) showRecords({ metric: "withoutDrag" });
    if (i === 2) showRecords({ metric: "accounts" });
    if (i === 3) change({ group: "day", blocks: [...new Set([...s.blocks, "Trend", "Ranking"])] });
  }
  function write(items) {
    setSaved(items);
    try {
      localStorage.setItem(storageKey, JSON.stringify(items));
    } catch {}
  }
  async function save() {
    try {
      const { id: link } = await request("save", last.current);
      const url = location.origin + "/v/" + link;
      write(
        [{ id: link, label: labels[s.group] + " · " + metrics[s.metric] }, ...saved.filter((x) => x.id !== link)].slice(
          0,
          30,
        ),
      );
      try {
        await navigator.clipboard.writeText(url);
        notify("已保存并复制固定链接");
      } catch {
        setPanel("saved");
      }
    } catch (e) {
      problem(e);
    }
  }
  const periods = { 1: "今天", 7: "近 7 天", 14: "近 14 天", 30: "近 30 天", 90: "近 90 天" };
  if (!s.period.days) periods.default = s.period.from || s.period.to ? "指定时段" : "累计";
  else periods[s.period.days] ??= "近 " + s.period.days + " 天";
  const prompts = {
    0: drag.includes(s.metric) ? "按下载渠道对比" : "按渠道看创建人数",
    1: "只看已创建未拖拽的用户",
    2: "核对绑定与注册人数",
    3: "按天看趋势",
  };
  const active = school && isInvite ? "0" : s.group === "channel" ? "2" : "1";
  function tab(v) {
    const blocks = ["MetricStrip", "Trend", "Ranking", "Notes"];
    if (v === "0") change({ metric: "signups", where: {}, group: "school", blocks });
    if (v === "1")
      change({ metric: "withDrag", group: "day", blocks, where: s.where?.school ? { school: s.where.school } : {} });
    if (v === "2")
      change({
        metric: "newUsers",
        group: "channel",
        blocks,
        where: s.where?.school ? { school: s.where.school } : {},
      });
  }
  const title =
    s.group === "day"
      ? school && isInvite
        ? "高校推广趋势"
        : drag.includes(s.metric)
          ? "用户激活分析"
          : metrics[s.metric] + "趋势"
      : titles[s.group];
  return (
    <>
      {busy && <div role="progressbar" className="loading" />}
      <header className="mast">
        <div className="canvas bar">
          {brand}
          <nav>
            <Tabs
              tabs={school ? tabs : tabs.slice(1)}
              variant="underline"
              value={active}
              onValueChange={tab}
              aria-label="切换分析维度"
            />
          </nav>
          <div className="actions">
            <Button variant="ghost" id="bookmarks" onClick={() => setPanel("saved")}>
              <BookmarksSimpleIcon size={17} />
              我的视图{saved.length > 0 && <Badge variant="secondary">{saved.length}</Badge>}
            </Button>
            <span className="split" />
            <Button aria-label="切换明暗主题" variant="ghost" shape="square" onClick={() => setDark(!dark)}>
              {dark ? <SunIcon size={18} /> : <MoonIcon size={18} />}
            </Button>
          </div>
        </div>
      </header>
      <main className="canvas">
        <div className="spread intro">
          <div>
            <div className="flexor headline">
              <h1>{title}</h1>
              <Badge variant="success">实时数据</Badge>
            </div>
            <div className="sub">
              {range[0]}
              {range[0] !== range[1] ? " – " + range[1] : ""}
              <span>·</span>北京时间 {asOf.slice(11)} 更新
              <Button
                size="sm"
                shape="square"
                variant="ghost"
                aria-label="刷新数据"
                disabled={busy}
                onClick={() => load()}
              >
                <ArrowCounterClockwiseIcon size={14} />
              </Button>
            </div>
          </div>
          <div className="actions controls">
            <Select
              value={String(s.period.days ?? "default")}
              aria-label="时间范围"
              items={periods}
              renderValue={(v) => (
                <span className="flexor">
                  <CalendarBlankIcon size={16} />
                  {periods[v]}
                </span>
              )}
              onValueChange={(v) => (v === "default" ? load({}) : change({ days: +v }))}
            />
            <Button variant="outline" id="adjust" onClick={() => setPanel("edit")}>
              <SlidersHorizontalIcon size={16} />
              调整视图
            </Button>
            <Button id="save" variant="primary" disabled={busy} onClick={save}>
              <BookmarkSimpleIcon size={16} />
              保存视图
            </Button>
          </div>
        </div>
        {filtered.length > 0 && (
          <div className="tags">
            {filtered.map(([k, v]) => (
              <Button
                key={k}
                data-filter={k}
                size="sm"
                variant="secondary"
                onClick={() => {
                  const where = { ...s.where };
                  delete where[k];
                  change({ where });
                }}
              >
                {v}
                <XIcon size={13} />
              </Button>
            ))}
            <Button variant="ghost" size="sm" onClick={() => change({ where: {} })}>
              清除筛选
            </Button>
          </div>
        )}
        <div className="stack">
          {(b.MetricStrip || b.Trend) && (
            <LayerCard className="summaryCard">
              {b.MetricStrip && <Strip m={b.MetricStrip} change={change} dark={dark} />}
              {b.Trend && (
                <Series
                  trend={b.Trend}
                  mode={s.chart}
                  setMode={(chart) => change({ chart })}
                  color={chartColor(0, dark)}
                  dark={dark}
                />
              )}
            </LayerCard>
          )}
          <div className="follow">
            <span className="hint">
              <SparkleIcon size={16} weight="fill" />
              继续追问
            </span>
            <div className="prompts">
              {[0, 1, school ? 2 : 3].map((i) => (
                <Button variant="outline" size="sm" key={i} data-ask={i} onClick={() => follow(i)}>
                  {prompts[i]}
                  <ArrowUpRightIcon size={13} />
                </Button>
              ))}
            </div>
          </div>
          {Object.keys(b).map((k) => (
            <React.Fragment key={k}>
              {k === "Ranking" && (
                <Ranking
                  key={s.group + JSON.stringify(s.where)}
                  groups={choicesForGroup}
                  data={b.Ranking}
                  drill={s.detail && s.group !== "day" ? drill : null}
                  change={change}
                />
              )}{" "}
              {k === "Records" && <Records key={JSON.stringify(opts)} data={b.Records} />}{" "}
              {k === "Notes" && <Notes data={b.Notes} />}
            </React.Fragment>
          ))}
        </div>
        <footer className="spread">
          <span>每 2 分钟自动更新 · {s.detail ? "仅原群成员可见" : "仅限原会话 · 汇总数据"}</span>
          <div className="flexor">
            <Button variant="ghost" size="sm" onClick={() => load({})}>
              恢复原视图
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setPanel("spec")}>
              <CodeIcon size={15} />
              查看 A2UI 配置
            </Button>
            <Button variant="ghost" size="sm" onClick={logout}>
              退出
            </Button>
          </div>
        </footer>
      </main>
      <Panel open={panel === "edit"} title="调整视图" onClose={close}>
        <div className="prefs">
          <div className="spread">
            <span>主要指标</span>
            <Select
              aria-label="主要指标"
              items={fields}
              value={s.metric}
              onValueChange={(metric) => change({ metric })}
            />
          </div>
          <div className="spread">
            <span>分组维度</span>
            <Select
              aria-label="分组维度"
              items={choicesForGroup}
              value={s.group}
              onValueChange={(group) => change({ group })}
            />
          </div>
          <div className="blocks">
            {Object.entries(modules).map(([k, name], i) => {
              const Icon = blockIcons[i],
                checked = s.blocks.includes(k);
              if (k === "Records" && (!s.detail || ["activeUsers", "interactingUsers"].includes(s.metric))) return null;
              return (
                <div className="spread" key={k}>
                  <span className="flexor">
                    <Icon size={17} />
                    {name}
                  </span>
                  <Switch
                    aria-label={name}
                    checked={checked}
                    disabled={busy || (checked && s.blocks.length === 1)}
                    onCheckedChange={(v) => change({ blocks: v ? [...s.blocks, k] : s.blocks.filter((x) => x !== k) })}
                  />
                </div>
              );
            })}
          </div>
          <div className="spread">
            <Button variant="ghost" onClick={() => load({})}>
              <ArrowCounterClockwiseIcon size={16} />
              重置
            </Button>
            <Button variant="primary" onClick={close}>
              完成
            </Button>
          </div>
        </div>
      </Panel>
      <Panel open={panel === "saved"} title="我的视图" onClose={close}>
        <div className="savedViews">
          {!saved.length ? (
            <p className="placeholder">点「保存视图」，下次就能在这里打开。</p>
          ) : (
            saved.map((v, i) => (
              <div key={v.id}>
                <div className="spread">
                  <a className="savedLink" href={"/v/" + v.id}>
                    {v.label}
                  </a>
                  <Button
                    variant="ghost"
                    shape="square"
                    aria-label="移除收藏"
                    onClick={() => write(saved.filter((_, j) => i !== j))}
                  >
                    <TrashIcon size={15} />
                  </Button>
                </div>
              </div>
            ))
          )}
          <p className="soft">收藏保存在本机浏览器。分享链接不会改变原有查看权限。</p>
        </div>
      </Panel>
      <Panel open={panel === "spec"} title="视图配置" onClose={close}>
        <div className="specbox">
          <Tabs
            tabs={[
              { value: "query", label: "查询与模块" },
              { value: "a2ui", label: "A2UI 1.0" },
            ]}
            value={spec ? "a2ui" : "query"}
            onValueChange={(v) => setSpec(v === "a2ui")}
          />
          <pre>
            {JSON.stringify(spec ? { ...screen.surface.createSurface, dataModel: Object.keys(b) } : s, null, 2)}
          </pre>
        </div>
      </Panel>
      {toast && (
        <div className="notice" role="status">
          <CheckIcon size={17} />
          {toast}
        </div>
      )}
    </>
  );
}
createRoot(document.querySelector("#app")).render(<App />);
