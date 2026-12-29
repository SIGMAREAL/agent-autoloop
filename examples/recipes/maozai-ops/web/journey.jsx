import React, { useState, useRef } from "react";
import { Tabs } from "@cloudflare/kumo/components/tabs";
import { LayerCard } from "@cloudflare/kumo/components/layer-card";
import { Select } from "@cloudflare/kumo/components/select";
import { Button } from "@cloudflare/kumo/components/button";
import { Badge } from "@cloudflare/kumo/components/badge";
import {
  CalendarBlankIcon,
  ArrowCounterClockwiseIcon,
  CaretRightIcon,
  ArrowRightIcon,
  CheckIcon,
  MoonIcon,
  SunIcon,
  LinkIcon,
  SignOutIcon,
  PathIcon,
  UsersIcon,
  ClockIcon,
  CheckCircleIcon,
  ArrowBendUpLeftIcon,
  CaretDownIcon,
} from "@phosphor-icons/react";

const fmt = (v, t) => (t ? ((v * 100) / t).toFixed(1) + "%" : "—");
const statuses = { inactive: "超时未继续", quit: "主动退出", ongoing: "观察中", completed: "已完成" };
const sum = (list) => list.reduce((n, x) => n + x.count, 0);
const ends = (p) => ["inactive", "quit"].includes(p.status);
const lost = (x) => x.inactive + x.quit;

function PathLine({ path, selected }) {
  const [expand, set] = useState(false);
  const list = path.steps;
  const short = list.length > 6 && !expand;
  const show = short ? [...list.slice(0, 1), null, ...list.slice(-4)] : list;
  return (
    <div className="journey-path">
      <div className="jr-meta">
        <b>{path.count} 人</b>
        <span>{path.branch}</span>
        <span className={"jr-" + path.status}>{statuses[path.status]}</span>
      </div>
      <div className="jr-route">
        {show.map((name, i) => {
          const original = short && i >= 2 ? list.length - 6 + i : i;
          const repeat = name && list.indexOf(name) < original;
          return (
            <React.Fragment key={i}>
              {i !== 0 && <ArrowRightIcon aria-hidden size={13} />}
              {name ? (
                <span title={repeat ? "再次到达" : undefined} className={name === selected ? "jr-mark" : ""}>
                  {repeat && <ArrowBendUpLeftIcon aria-label="返回" size={13} />}
                  {name}
                </span>
              ) : (
                <button onClick={() => set(true)}>展开 {list.length - 5} 步</button>
              )}
            </React.Fragment>
          );
        })}
        {expand && <button onClick={() => set(false)}>收起</button>}
      </div>
    </div>
  );
}

const flowNames = { new: "新用户", existing: "已有宠物", public: "公共宠物", issues: "异常" };
const outcomes = { completed: "后续完成", resumed: "已恢复未完成", unconfirmed: "未确认恢复" };
const flowHelp = {
  new: "自带照片创建 · 包含首次注册和老用户新建",
  existing: "同步已有宠物或恢复未完成的创建",
  public: "选择公共宠物 · 领养记录来自业务库，完成以引导结束为准",
  issues: "覆盖所有尝试，按人去重 · 同一人可遇到多种异常，超时不单独计入",
};
function Issues({ incidents }) {
  const [label, select] = useState("");
  const detail = useRef(null);
  const group = incidents.groups.find((x) => x.label === label) ?? incidents.groups[0];
  if (!group) return <LayerCard className="jr-empty">所选时段没有记录到异常或恢复事件。</LayerCard>;
  return (
    <div className="jr-grid jr-issues">
      <LayerCard className="sheet jr-graph">
        <div className="spread jr-padded">
          <h2>哪里出现异常</h2>
          <span className="soft">选择一行查看后续</span>
        </div>
        <div className="jr-row jr-caps">
          <span>异常或恢复记录</span>
          <span>涉及人数</span>
          <span>记录</span>
          <span>后续完成</span>
          <span />
        </div>
        {incidents.groups.map((g, i) => (
          <button
            key={g.label}
            className="jr-row jr-select"
            aria-pressed={group === g}
            onClick={() => {
              select(g.label);
              if (matchMedia("(max-width:880px)").matches)
                detail.current?.scrollIntoView({ behavior: "smooth", block: "start" });
            }}
          >
            <span className="jr-step">
              <i>{i + 1}</i>
              {g.label}
            </span>
            <span className="jr-volume">
              <span className="jr-track">
                <span style={{ width: fmt(g.people, incidents.people) }} />
              </span>
              <b>{g.people}</b>
            </span>
            <b>{g.events}</b>
            <span className="jr-completed">{g.completed}</span>
            <CaretRightIcon size={14} />
          </button>
        ))}
        <div className="jr-caption">
          记录含重复上报和重试。人数按异常类型分别去重，不能相加。仅打开失败页时，具体原因仍待核实。
        </div>
      </LayerCard>
      <LayerCard ref={detail} className="sheet jr-right">
        <div className="spread jr-padded">
          <h2>{group.label}</h2>
          <span className="soft">
            {group.people} 人 · {group.events} 条记录
          </span>
        </div>
        <div className="jr-resolution">
          {Object.entries(outcomes).map(([key, title]) => (
            <div key={key}>
              <b className={"jr-" + key}>{group[key]}</b>
              <span>{title}</span>
            </div>
          ))}
        </div>
        {group.routes.map((x, i) => (
          <div className="journey-path" key={i}>
            <div className="jr-meta">
              <b>{x.count} 人</b>
              <span>{statuses[x.status]}</span>
              <span className={"jr-" + x.result}>{outcomes[x.result]}</span>
            </div>
            <div className="jr-route">
              <span>{x.from}</span>
              {x.via && x.via !== x.last && (
                <>
                  <ArrowRightIcon size={13} />
                  <span className="jr-mark">{x.via}</span>
                </>
              )}
              <ArrowRightIcon size={13} />
              <span>{x.last}</span>
            </div>
          </div>
        ))}
        <div className="jr-caption">
          每人展示该类最近一次记录及后续进展。已恢复表示观察到了继续操作或恢复就绪，未必已完成整个引导。
        </div>
      </LayerCard>
    </div>
  );
}

export function Journey({ data, initialTab, brand, dark, setDark, logout, asOf, range, days, busy, refresh, save }) {
  const [tab, setTab] = useState(initialTab || "new");
  const { incidents, unassigned } = data;
  const selectedFlow = data.flows[tab] || data.flows.new;
  const { totals: t, paths, pages, order, beforeGeneration, desktopWithoutCompletion } = selectedFlow;
  const [focus, choose] = useState(""),
    [selected, pick] = useState(""),
    [mode, select] = useState("stopped"),
    [note, setNote] = useState(""),
    [limit, more] = useState(6);
  const pathSection = useRef(null),
    detail = useRef(null);
  const map = new Map(pages.map((p) => [p.label, p]));
  const stages = order
    .map((stage, i) => {
      const items = pages.filter((p) => p.stage === stage).sort((a, b) => lost(b) - lost(a) || b.reached - a.reached);
      const visitors = paths.filter((p) => p.steps.some((s) => map.get(s)?.stage === stage));
      const stopped = visitors.filter((p) => ends(p) && map.get(p.steps.at(-1))?.stage === stage);
      return { stage, items, rank: i, reached: sum(visitors), stopped: sum(stopped) };
    })
    .filter((x) => x.reached);
  const top = [...pages].sort((a, b) => lost(b) - lost(a) || b.reached - a.reached)[0];
  const stage = stages.find((x) => x.stage === focus) || stages.find((x) => x.stage === top?.stage);
  const page = stage?.items.find((p) => p.label === selected) || stage?.items[0];
  const subset = page ? paths.filter((p) => p.steps.includes(page.label)) : [];
  const stopped = subset.filter((p) => p.steps.at(-1) === page.label && ends(p));
  const next = new Map();
  for (const p of subset) {
    const after = p.steps[p.steps.lastIndexOf(page.label) + 1] || statuses[p.status];
    next.set(after, (next.get(after) || 0) + p.count);
  }
  const list =
    mode === "all"
      ? paths
      : mode === "reached"
        ? subset
        : mode === "early"
          ? paths.filter((p) => ends(p) && p.steps.every((k) => map.get(k).rank < 4))
          : mode === "late"
            ? paths.filter((p) => ends(p) && p.steps.some((k) => map.get(k).rank === 6))
            : stopped;
  const destinations = [...next].sort((a, b) => b[1] - a[1]);
  const go = (key, scroll = false) => {
    select(key);
    more(6);
    if (scroll) pathSection.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  const reset = () => {
    pick("");
    choose("");
    go("stopped");
    setNote("");
  };
  const period = { 1: "今天", 7: "近 7 天", 14: "近 14 天", 30: "近 30 天", 90: "近 90 天" };
  if (!days) period.fixed = "指定时段";
  else period[days] ??= "近 " + days + " 天";
  const copy = async () => {
    try {
      const url = await save(tab);
      await navigator.clipboard.writeText(url);
      setNote("链接已复制");
    } catch {
      setNote("复制失败，请重试");
    }
    setTimeout(() => setNote(""), 3000);
  };
  const kpis =
    tab === "issues"
      ? [
          ["涉及用户", incidents.people, UsersIcon, "跨流程去重", "entered"],
          ["后续完成", incidents.completed, CheckCircleIcon, "最终完成了引导", "completed"],
          ["已恢复未完成", incidents.resumed, ArrowCounterClockwiseIcon, "有继续操作的记录", "entered"],
          ["未确认恢复", incidents.unconfirmed, ClockIcon, "未看到后续恢复证据", "inactive"],
        ]
      : [
          ["进入流程", t.people, UsersIcon, "占全部进入者 " + fmt(t.people, data.totals.people), "entered"],
          ...(tab === "public"
            ? [["核实领养", selectedFlow.claimed, CheckIcon, "本次已生成领养记录", "completed"]]
            : []),
          ["完成引导", t.completed, CheckCircleIcon, "完成率 " + fmt(t.completed, t.people), "completed"],
          ...(tab === "public" ? [] : [["主动退出", t.quit, SignOutIcon, "最后明确取消或退出", "quit"]]),
          [
            "超时未继续",
            t.inactive,
            ClockIcon,
            tab === "public" ? "主动退出 " + t.quit + " 人" : "超过 30 分钟无引导活动",
            "inactive",
          ],
        ];

  return (
    <div className="journey">
      <header className="mast">
        <div className="canvas bar">
          {brand}
          <span className="jr-crumb">
            <CaretRightIcon size={14} />
            新手引导
          </span>
          <div className="actions">
            <Button variant="ghost" shape="square" aria-label="切换明暗主题" onClick={() => setDark(!dark)}>
              {dark ? <SunIcon size={18} /> : <MoonIcon size={18} />}
            </Button>
            <span className="split" />
            <Button variant="ghost" onClick={logout}>
              <SignOutIcon size={16} />
              退出登录
            </Button>
          </div>
        </div>
      </header>
      <main className="canvas">
        <div className="spread intro">
          <div>
            <div className="flexor headline">
              <h1>新手引导路径与流失</h1>
              <Badge variant="success">实时数据</Badge>
            </div>
            <div className="sub">
              {range.join(" – ")}
              <span>·</span>截至北京时间 {asOf.slice(0, 10) === range[1] ? asOf.slice(11) : asOf}
              <Button
                shape="square"
                size="sm"
                variant="ghost"
                aria-label="刷新数据"
                disabled={busy}
                onClick={() => refresh()}
              >
                <ArrowCounterClockwiseIcon size={14} />
              </Button>
            </div>
          </div>
          <div className="actions controls">
            <Select
              value={String(days ?? "fixed")}
              items={period}
              aria-label="时间范围"
              renderValue={(v) => (
                <span className="flexor">
                  <CalendarBlankIcon size={16} />
                  {period[v]}
                </span>
              )}
              onValueChange={(v) => {
                reset();
                refresh(v === "fixed" ? {} : { days: Number(v) });
              }}
            />
            <Button variant="primary" disabled={busy} onClick={copy}>
              {note === "链接已复制" ? <CheckIcon /> : <LinkIcon />}
              {note || "复制固定链接"}
            </Button>
          </div>
        </div>
        <div className="stack">
          <div className="jr-overview">
            <div className="jr-scope">
              <b>{data.totals.people} 人进入引导</b>
              <span>{data.totals.attempts} 次尝试</span>
              <span>{data.totals.completed} 人完成</span>
              {unassigned.people > 0 && (
                <details>
                  <summary>{unassigned.people} 人未分流</summary>
                  <div>
                    尚未确认进入哪条流程，保留在总人数中。
                    {unassigned.last.map((x) => x.label + " " + x.count + " 人").join("、")}
                  </div>
                </details>
              )}
            </div>
            <Tabs
              className="jr-tabs"
              aria-label="引导流程"
              value={tab}
              onValueChange={(value) => {
                setTab(value);
                reset();
              }}
              tabs={Object.entries(flowNames).map(([value, label]) => ({
                value,
                label: (
                  <span className="jr-tab">
                    {label}
                    <b>{value === "issues" ? incidents.people : data.flows[value].totals.people}</b>
                  </span>
                ),
              }))}
            />
          </div>
          <div className="jr-help">{flowHelp[tab]}</div>
          <LayerCard className="sheet jr-kpis">
            {kpis.map(([label, value, Icon, hint, key]) => (
              <div key={key}>
                <span className="flexor">
                  <Icon size={17} className={"jr-" + key} />
                  {label}
                </span>
                <strong>
                  {value}
                  <small>人</small>
                </strong>
                <span className="soft">{hint}</span>
              </div>
            ))}
          </LayerCard>
          {busy && (
            <div role="status" className="soft">
              正在读取最新路径…
            </div>
          )}
          {tab === "issues" ? (
            <Issues incidents={incidents} />
          ) : !t.people ? (
            <LayerCard className="jr-empty">这个时段没有记录到{flowNames[tab]}流程。可以切换时间范围查看。</LayerCard>
          ) : (
            <>
              {lost(t) > 0 && (
                <div className="jr-insights">
                  <span>
                    <b>{lost(t)} 人</b> 未继续
                  </span>
                  {beforeGeneration > 0 && (
                    <button onClick={() => go("early", true)}>
                      {beforeGeneration} 人还没走到{tab === "new" ? "生成" : "同步或恢复"} <ArrowRightIcon size={14} />
                    </button>
                  )}
                  {desktopWithoutCompletion > 0 && (
                    <button onClick={() => go("late", true)}>
                      {desktopWithoutCompletion} 人已看到桌面引导，未收到完成记录 <ArrowRightIcon size={14} />
                    </button>
                  )}
                </div>
              )}
              <div className="jr-grid">
                <LayerCard className="sheet jr-graph">
                  <div className="spread jr-padded">
                    <h2>用户在哪一步停下</h2>
                    <div className="jr-legend">
                      <span>到达</span>
                      <span>停留</span>
                    </div>
                  </div>
                  <div className="jr-row jr-caps">
                    <span>引导阶段</span>
                    <span>到达人数</span>
                    <span>停留</span>
                    <span>占到达</span>
                    <span />
                  </div>
                  {stages.map((s, i) => (
                    <button
                      key={s.stage}
                      className="jr-row jr-select"
                      aria-pressed={s === stage}
                      onClick={() => {
                        choose(s.stage);
                        pick("");
                        go(s.stopped ? "stopped" : "reached");
                        if (matchMedia("(max-width: 880px)").matches)
                          detail.current?.scrollIntoView({ behavior: "smooth", block: "start" });
                      }}
                    >
                      <span className="jr-step">
                        <i>{i + 1}</i>
                        {s.stage}
                        {s.rank < 2 && <small className="jr-optional">可跳过</small>}
                      </span>
                      <span className="jr-volume">
                        <span className="jr-track">
                          <span style={{ width: (s.reached / t.people) * 100 + "%" }}>
                            <i style={{ width: (s.stopped / s.reached) * 100 + "%" }} />
                          </span>
                        </span>
                        <b>{s.reached}</b>
                      </span>
                      <b className={s.stopped ? "jr-inactive" : "soft"}>{s.stopped}</b>
                      <span>{fmt(s.stopped, s.reached)}</span>
                      <CaretRightIcon size={14} />
                    </button>
                  ))}
                  <div className="jr-caption">
                    停留含主动退出和超时未继续。已登录或从中途恢复的用户可能跳过入口和登录，各阶段按实际到达分别计数。
                    {t.ongoing > 0 && t.ongoing + " 人仍在观察。"}
                  </div>
                </LayerCard>
                <section className="jr-right" ref={detail}>
                  <LayerCard className="sheet">
                    <div className="spread jr-padded">
                      <h2>{stage.stage}</h2>
                      <span className="soft">{stage.stopped} 人停在此阶段</span>
                    </div>
                    <div className="jr-pages">
                      {stage.items.map((p) => (
                        <button
                          key={p.label}
                          aria-pressed={p === page}
                          onClick={() => {
                            pick(p.label);
                            go(lost(p) ? "stopped" : "reached");
                          }}
                        >
                          <span>{p.label}</span>
                          <span>{p.reached} 人到达</span>
                          <b>停留 {lost(p)}</b>
                        </button>
                      ))}
                    </div>
                    <div className="jr-exit">
                      <h3>{page.label}之后</h3>
                      <div className="jr-statement">
                        <strong>{lost(page)} 人</strong>停在这里，占到达用户的 <b>{fmt(lost(page), page.reached)}</b>
                      </div>
                      {destinations.map(([key, n]) => (
                        <div key={key} className="jr-dest">
                          <span>{key}</span>
                          <i>
                            <i
                              className={["超时未继续", "主动退出"].includes(key) ? "jr-warm" : ""}
                              style={{ width: (n / page.reached) * 100 + "%" }}
                            />
                          </i>
                          <b>{n} 人</b>
                        </div>
                      ))}
                      <Button variant="outline" size="sm" onClick={() => go(lost(page) ? "stopped" : "reached", true)}>
                        查看{lost(page) ? "停留用户" : "到达用户"}路径 <ArrowRightIcon size={14} />
                      </Button>
                    </div>
                  </LayerCard>
                </section>
              </div>
              <section ref={pathSection} className="jr-paths">
                <LayerCard className="sheet">
                  <div className="spread jr-padded">
                    <div>
                      <h2 className="flexor">
                        <PathIcon size={18} />
                        实际页面路径 <span className="soft">{sum(list)} 人</span>
                      </h2>
                      <div className="sub">
                        {mode === "all"
                          ? "所有进入者"
                          : mode === "early"
                            ? "未到生成或同步"
                            : mode === "late"
                              ? "到过桌面引导，未收到完成记录"
                              : (mode === "reached" ? "到达过" : "最后停在") + "「" + page.label + "」"}{" "}
                        · 相同路径合并，保留回退
                      </div>
                    </div>
                    <Select
                      aria-label="路径范围"
                      items={{
                        stopped: "停在此页",
                        reached: "到过此页",
                        early: "生成或同步前停下",
                        late: "桌面引导未完成",
                        all: "所有用户",
                      }}
                      value={mode}
                      onValueChange={(v) => go(v)}
                    />
                  </div>
                  {list.slice(0, limit).map((p) => (
                    <PathLine
                      key={JSON.stringify(p)}
                      path={p}
                      selected={["reached", "stopped"].includes(mode) ? page.label : ""}
                    />
                  ))}
                  {!list.length && <div className="jr-empty">没有用户停在这一步。</div>}
                  {list.length > limit && (
                    <div className="jr-more">
                      <Button variant="ghost" onClick={() => more(limit + 10)}>
                        查看更多路径 <CaretDownIcon size={14} />
                      </Button>
                    </div>
                  )}
                </LayerCard>
              </section>
            </>
          )}
          <details className="jr-foot">
            <summary>统计口径与数据来源</summary>
            <p>
              PostHog 生产环境 · 排除已标记的测试用户。统计在所选时段内开始的引导，包含未登录访客。按 PostHog
              身份去重，每人取最后完成的一次，未完成者取最后活动的一次。流程切换时按最后可确认的分支分流，当前分支不混入先前的生成与同步步骤。新用户指自带照片创建流程，不等于注册人数。异常汇总所有尝试，可与前三类重叠。同一阶段、页面重复进入只算一次，去向取最后一次访问之后的页面。
            </p>
            <p>
              旧版共用的页面按进入动作、拍照指引及当次领养记录区分。证据不足时保留为待确认。完成指 App
              上报引导完成。主动退出看最后的明确退出事件。超过 30
              分钟无新引导事件且未完成记为超时，恢复后重新计算。最后停留页不能直接说明流失原因。
            </p>
          </details>
        </div>
      </main>
    </div>
  );
}
