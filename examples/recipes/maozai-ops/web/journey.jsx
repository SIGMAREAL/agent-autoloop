import React, { useState, useRef } from "react";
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

export function Journey({ data, brand, dark, setDark, logout, asOf, range, days, busy, refresh, save }) {
  const { totals: t, paths, pages, order, beforeGeneration, desktopWithoutCompletion } = data;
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
      const url = await save();
      await navigator.clipboard.writeText(url);
      setNote("链接已复制");
    } catch {
      setNote("复制失败，请重试");
    }
    setTimeout(() => setNote(""), 3000);
  };
  const kpis = [
    ["进入引导", t.people, UsersIcon, t.attempts + " 次尝试", "entered"],
    ["完成引导", t.completed, CheckCircleIcon, "完成率 " + fmt(t.completed, t.people), "completed"],
    ["主动退出", t.quit, SignOutIcon, "明确取消或退出", "quit"],
    ["超时未继续", t.inactive, ClockIcon, "超过 30 分钟无活动", "inactive"],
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
          {!t.people ? (
            <LayerCard className="jr-empty">这个时段没有记录到新开始的引导。可以切换时间范围查看。</LayerCard>
          ) : (
            <>
              {lost(t) > 0 && (
                <div className="jr-insights">
                  <span>
                    <b>{lost(t)} 人</b> 未继续
                  </span>
                  <button onClick={() => go("early", true)}>
                    {beforeGeneration} 人还没走到生成或同步 <ArrowRightIcon size={14} />
                  </button>
                  <button onClick={() => go("late", true)}>
                    {desktopWithoutCompletion} 人已看到桌面引导，未收到完成记录 <ArrowRightIcon size={14} />
                  </button>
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
                    停留含主动退出和超时未继续。部分用户从中途进入或跳过步骤，各阶段独立计数。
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
              身份去重，同一人的多次尝试只选最后一次完成的路径，未完成者取最后活动的路径。仅统计实际显示过的页面，同一阶段、页面重复进入只算一次，去向取最后一次访问之后的页面。
            </p>
            <p>
              完成指 App 上报引导完成。主动退出看最后的明确退出事件。超过 30
              分钟无新引导事件且未完成记为超时，恢复后重新计算。最后停留页不能直接说明流失原因。
            </p>
          </details>
        </div>
      </main>
    </div>
  );
}
