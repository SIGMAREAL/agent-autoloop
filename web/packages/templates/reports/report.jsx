import React, { useState } from "react";
import { Journey } from "./journey.jsx";
import { Header, Share } from "@maozai/ui";
import { LayerCard } from "@cloudflare/kumo/components/layer-card";
import { Button } from "@cloudflare/kumo/components/button";
import { DataGrid } from "../components/table.jsx";
import { MetricStrip, liveMetrics } from "../components/metric.jsx";
import { Select } from "@cloudflare/kumo/components/select";
import { Dialog } from "@cloudflare/kumo/components/dialog";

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
  ChartLineIcon,
  CodeIcon,
  XIcon,
  ArrowDownIcon,
  CaretRightIcon,
  CaretLeftIcon,
  MagnifyingGlassIcon,
  SlidersHorizontalIcon,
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
import Series from "../components/chart.jsx";
import { reportSections as modules, metrics, unit } from "@maozai/a2ui";
export const labels = { school: "学校", day: "日期", system: "系统版本", channel: "下载渠道" };
const channels = labels;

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
        <DataGrid
          label="分组排名"
          columns={[
            { name: labels[group], sticky: "left" },
            ...fields.map((k, i) => ({
              name: metrics[k],
              className: i === 0 ? "em" : "",
              align: "right",
              head: (
                <Button variant="ghost" size="sm" onClick={() => change({ metric: k })}>
                  {metrics[k]}
                  {!i && <ArrowDownIcon size={13} />}
                </Button>
              ),
            })),
            { name: "查看明细", head: <span className="visuallyHidden">查看明细</span> },
          ]}
          rows={view.map((r) => ({
            id: r.key,
            "data-group": r.key,
            onClick: drill ? () => drill(r.key) : undefined,
            style: { cursor: drill ? "pointer" : "default" },
            cells: [
              <Button
                variant="ghost"
                className="namebtn"
                disabled={!drill}
                aria-label={drill ? "查看" + r.key + "明细" : r.key}
              >
                <span className="rank">{ranking.indexOf(r) + 1}</span>
                {r.key}
              </Button>,
              ...fields.map((k, j) =>
                j ? (
                  <span className="num">{r[k]}</span>
                ) : (
                  <div className="measure">
                    <Meter label={r.key + "的" + metrics[k]} value={r[k]} max={max} showValue={false} />
                    <strong>{r[k]}</strong>
                  </div>
                ),
              ),
              drill && <CaretRightIcon size={15} className="soft" />,
            ],
          }))}
        />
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
          <DataGrid
            label="账号明细"
            columns={data.headers.map((name, i) => ({ name, sticky: i === 0 ? "left" : undefined }))}
            rows={list.slice(i * limit, (i + 1) * limit).map((r) => ({ cells: r.map((x) => x ?? "未上报") }))}
          />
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

const storageKey = "maozai-live-v1";
const pick = () => {
  try {
    return JSON.parse(localStorage.getItem(storageKey) || "[]")
      .filter((x) => /^[a-f0-9]{64}$/.test(x.id) && typeof x.label === "string")
      .slice(0, 30);
  } catch {
    return [];
  }
};
const layoutFields = ({ metric, group, blocks, chart, where }) => ({ metric, group, blocks, chart, where });
const titles = { school: "高校推广分析", channel: "下载渠道分析", system: "系统版本分析", day: "每日运营分析" };
const invite = ["signups", "accounts", "uses", "at_creation", "unverified"],
  drag = ["newUsers", "withDrag", "withoutDrag"];
const subset = (obj, keys) => Object.fromEntries(keys.map((k) => [k, obj[k]]));
export default function Report({ screen, theme, logout, busy, load, edits, saveView, problem }) {
  const { dark } = theme;
  const [saved, setSaved] = useState(pick),
    [panel, setPanel] = useState(""),
    [spec, setSpec] = useState(false);
  function close() {
    setPanel("");
    setSpec(false);
  }
  const { layout: s, blocks: b, asOf, range } = screen;
  if (b.Journey && !b.Journey.flows) return <main className="canvas jr-empty">引导看板正在更新，请稍后刷新。</main>;
  if (b.Journey)
    return (
      <Journey
        data={b.Journey}
        initialTab={s.onboardingView}
        {...{ theme, logout, asOf, range, busy }}
        days={s.period.days}
        refresh={load}
        save={async (onboardingView) => {
          const { id } = await saveView({ ...edits, onboardingView });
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
  const windowArgs = edits.days ? { days: edits.days } : {};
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
      const { id: link } = await saveView(edits);
      const url = location.origin + "/v/" + link;
      write(
        [{ id: link, label: labels[s.group] + " · " + metrics[s.metric] }, ...saved.filter((x) => x.id !== link)].slice(
          0,
          30,
        ),
      );
      return url;
    } catch (e) {
      problem(e);
    }
  }
  const periods = { 1: "今天", 7: "近 7 天", 14: "近 14 天", 30: "近 30 天", 90: "近 90 天" };
  if (!s.period.days) periods.default = s.period.from || s.period.to ? "指定时段" : "累计";
  else periods[s.period.days] ??= "近 " + s.period.days + " 天";
  const prompts = {
    0: drag.includes(s.metric) ? "按下载渠道对比" : "按渠道看开始创建的人数",
    1: "只看暂未确认创建成功的用户",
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
      <Header
        theme={theme}
        name="运营"
        logout={logout}
        actions={
          <Button variant="ghost" id="bookmarks" onClick={() => setPanel("saved")}>
            <BookmarksSimpleIcon size={17} />
            我的视图{saved.length > 0 && <Badge variant="secondary">{saved.length}</Badge>}
          </Button>
        }
      >
        <nav>
          <Tabs
            tabs={school ? tabs : tabs.slice(1)}
            variant="underline"
            value={active}
            onValueChange={tab}
            aria-label="切换分析维度"
          />
        </nav>
      </Header>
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
            <Share label="保存视图" success="已保存并复制" id="save" busy={busy} getLink={save} />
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
              {b.MetricStrip && (
                <MetricStrip
                  items={liveMetrics(b.MetricStrip)}
                  selected={b.MetricStrip.metric}
                  change={change}
                  dark={dark}
                />
              )}
              {b.Trend && (
                <Series
                  label={"每日" + metrics[b.Trend.metric]}
                  items={b.Trend.chart.map((x) => ({ label: x.date.slice(5).replace("-", "/"), value: x.total }))}
                  unit={unit(b.Trend.metric)}
                  mode={s.chart}
                  setMode={(chart) => change({ chart })}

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
    </>
  );
}
