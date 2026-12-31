import * as core from "@a2ui/web_core/v1_0";
import { z } from "zod-v3";
import { pageSurface } from "../../../../plugins/feishu-replies/design.mjs";
import { installDesign, pageResolver } from "../../../../plugins/feishu-replies/web.mjs";
import { brandIcon } from "./brand.mjs";
import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Button } from "@cloudflare/kumo/components/button";
import { Input } from "@cloudflare/kumo/components/input";
import { Badge } from "@cloudflare/kumo/components/badge";
import { Checkbox } from "@cloudflare/kumo/components/checkbox";
import { Tabs } from "@cloudflare/kumo/components/tabs";
import { Select } from "@cloudflare/kumo/components/select";
import {
  ClockIcon,
  CheckIcon,
  DownloadSimpleIcon,
  FolderSimpleIcon,
  FolderOpenIcon,
  ImagesSquareIcon,
  LinkIcon,
  ListIcon,
  MagnifyingGlassIcon,
  SquaresFourIcon,
  XIcon,
  LockSimpleIcon,
} from "@phosphor-icons/react";
import "@cloudflare/kumo/styles/standalone";
import "../../../../plugins/feishu-replies/design.css";
import "./styles.css";
import { describe, browse, totalSize, bytes } from "./catalog.mjs";
import { Gallery, Viewer } from "./cards.jsx";
import { download } from "./download.mjs";

const root = document.querySelector("#root");
installDesign("assets");
const files = Array.from(root.querySelectorAll("a[data-size]"), (link) =>
  describe(link.textContent, Number(link.dataset.size), link.pathname),
);
const expires = Number(root.querySelector("[data-expires]").dataset.expires);
const spec = pageSurface(location.origin, "assets", ["Library"], { Library: { files, expires } });
const resolve = pageResolver(core, z, location.origin, "assets");
const { Library: payload } = await resolve(spec);

function libraryProps({ files, expires }) {
  const until = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "long",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(expires);
  const folders = new Map();
  for (const f of files) folders.set(f.folder, (folders.get(f.folder) || 0) + 1);
  return { files, expires, until, folders };
}
const types = { all: "全部", image: "图片", video: "视频", file: "文件" };

function Brand() {
  return (
    <div className="brand">
      <img width="35" height="35" alt="" src={brandIcon} />
      猫在素材库
    </div>
  );
}

function CopyLink() {
  const [copied, setCopied] = useState(false);
  const [manual, setManual] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(location.origin + location.pathname);
      setCopied(true);
      setTimeout(() => setCopied(false), 2400);
    } catch {
      setManual(true);
    }
  }
  return (
    <div className="copy">
      <Button variant="outline" aria-label="复制分享链接" onClick={copy}>
        {copied ? <CheckIcon size={16} /> : <LinkIcon size={16} />}
        <span className="copyLabel">{copied ? "已复制" : "复制链接"}</span>
      </Button>
      {manual && (
        <div className="manual">
          <Input
            readOnly
            aria-label="长按复制链接"
            onFocus={(e) => e.target.select()}
            autoFocus
            value={location.origin + location.pathname}
          />
          <Button variant="ghost" aria-label="关闭" shape="square" onClick={() => setManual(false)}>
            <XIcon />
          </Button>
        </div>
      )}
    </div>
  );
}

function Library({ files, expires, until, folders }) {
  const [folder, setFolder] = useState("");
  const [search, setSearch] = useState("");
  const [kind, setKind] = useState("all");
  const [order, setOrder] = useState("gallery");
  const [view, setView] = useState("tiles");
  const [selection, pick] = useState(new Set());
  const [opened, open] = useState(null);
  const [job, setJob] = useState(null);
  const [failed, setFailed] = useState(false);
  const [expired, setExpired] = useState(false);
  const input = useRef(null);
  const abort = useRef(null);
  useEffect(() => {
    const timer = setTimeout(
      () => {
        setExpired(true);
        abort.current?.abort();
      },
      Math.max(0, expires - Date.now()),
    );
    return () => clearTimeout(timer);
  }, []);
  useEffect(() => {
    function keyboard(e) {
      if (e.key === "/" && e.target.tagName !== "INPUT" && opened === null) {
        e.preventDefault();
        input.current?.focus();
      }
    }
    document.addEventListener("keydown", keyboard);
    return () => document.removeEventListener("keydown", keyboard);
  }, [opened]);

  if (expired)
    return (
      <div className="nothing">
        <ClockIcon size={40} />
        <h2>分享已过期</h2>
        <p>请在飞书中向猫在助手重新获取链接。</p>
      </div>
    );
  const scope = browse(files, folder, search, "all", order);
  const visible = scope.filter((f) => kind === "all" || f.kind === kind);
  const nSelected = visible.filter((f) => selection.has(f)).length;
  const all = visible.length > 0 && nSelected === visible.length;
  const selected = [...selection];
  function toggle(items, include) {
    const next = new Set(selection);
    for (const f of items) include ? next.add(f) : next.delete(f);
    pick(next);
  }
  function choose(key) {
    setFolder(key);
    setKind("all");
    setSearch("");
    window.scrollTo({ top: 0 });
  }
  async function save(items) {
    if (job || !items.length) return;
    setFailed(false);
    abort.current = new AbortController();
    try {
      setJob([0, items.length]);
      await download(items, abort.current.signal, (n) => setJob([n, items.length]));
    } catch (e) {
      if (e.name !== "AbortError") setFailed(true);
    } finally {
      setJob(null);
    }
  }
  const tabs = Object.entries(types).map(([value, label]) => ({
    value,
    label: (
      <span className="tab">
        {label}
        <small>{value === "all" ? scope.length : scope.filter((f) => f.kind === value).length}</small>
      </span>
    ),
  }));
  const title = folder || "全部素材";
  const filtered = folder || kind !== "all" || search.trim();
  const deadline = (
    <span className="deadline">
      <ClockIcon size={16} />
      <span>
        有效至 {until}
        <span className="tz">（北京时间）</span>
      </span>
    </span>
  );
  return (
    <>
      <header className="mast">
        <Brand />
        <div className="security">
          <Badge variant="outline">
            <LockSimpleIcon size={13} />
            只读分享
          </Badge>
          {deadline}
        </div>
        <div className="actions">
          <CopyLink />
          <Button
            variant="primary"
            icon={DownloadSimpleIcon}
            disabled={!!job || (!visible.length && !selected.length)}
            onClick={() => save(selection.size ? selected : visible)}
          >
            {selection.size ? "下载选中" : filtered ? "下载当前" : "下载全部"}
          </Button>
        </div>
      </header>
      <div className="workspace">
        <aside>
          <nav aria-label="素材分类">
            <button className="folder" aria-current={!folder ? "page" : undefined} onClick={() => choose("")}>
              <ImagesSquareIcon weight="duotone" size={20} />
              全部素材<small>{files.length}</small>
            </button>
            <h2>文件夹</h2>
            {[...folders].map(([name, count]) => {
              const Icon = name === folder ? FolderOpenIcon : FolderSimpleIcon;
              return (
                <button
                  className="folder"
                  key={name}
                  title={name}
                  aria-current={name === folder ? "page" : undefined}
                  onClick={() => choose(name)}
                >
                  <Icon size={18} weight="duotone" />
                  <span>{name}</span>
                  <small>{count}</small>
                </button>
              );
            })}
          </nav>
        </aside>
        <main className="library">
          <div className="heading">
            <div>
              <h1>{title}</h1>
              <span aria-live="polite">
                {visible.length} 个文件 <i>·</i> {bytes(totalSize(visible))}
              </span>
            </div>
            <div className="mobileFolders">
              <Select
                aria-label="切换文件夹"
                className="mobileFolderSelect"
                value={folder}
                onValueChange={(v) => choose(v ?? "")}
                items={[{ label: "全部素材", value: "" }, ...[...folders.keys()].map((f) => ({ value: f, label: f }))]}
              />
            </div>
            <div className="searchBox">
              <MagnifyingGlassIcon size={17} />
              <Input
                ref={input}
                type="text"
                aria-label="搜索素材"
                placeholder="搜索文件名或文件夹"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") setSearch("");
                }}
              />
              {search ? (
                <button
                  aria-label="清除搜索"
                  onClick={() => {
                    setSearch("");
                    input.current.focus();
                  }}
                >
                  <XIcon size={15} />
                </button>
              ) : (
                <kbd>/</kbd>
              )}
            </div>
          </div>
          <div className="toolbar">
            <Tabs className="types" value={kind} tabs={tabs} aria-label="素材类型" onValueChange={setKind} />
            <div className="tools">
              <Checkbox
                aria-label="全选当前结果"
                label="全选"
                checked={all}
                indeterminate={nSelected > 0 && !all}
                disabled={!visible.length}
                onCheckedChange={() => toggle(visible, !all)}
              />
              <Select
                aria-label="排序方式"
                className="order"
                value={order}
                onValueChange={setOrder}
                items={{ gallery: "默认排序", name: "按名称", size: "体积从大到小" }}
              />
              <div className="switcher">
                <Button
                  variant="ghost"
                  aria-label="网格视图"
                  aria-pressed={view === "tiles"}
                  shape="square"
                  onClick={() => setView("tiles")}
                >
                  <SquaresFourIcon size={18} weight="fill" />
                </Button>
                <Button
                  variant="ghost"
                  aria-label="列表视图"
                  aria-pressed={view === "list"}
                  shape="square"
                  onClick={() => setView("list")}
                >
                  <ListIcon size={19} weight="bold" />
                </Button>
              </div>
            </div>
          </div>
          {!visible.length ? (
            <div className="nothing">
              <MagnifyingGlassIcon size={40} />
              <h2>没有找到符合条件的素材</h2>
              <Button onClick={() => choose("")} variant="outline">
                清除筛选
              </Button>
            </div>
          ) : (
            <Gallery
              files={visible}
              view={view}
              selection={selection}
              toggle={(f) => toggle([f], !selection.has(f))}
              open={open}
            />
          )}
        </main>
      </div>
      {(job || selection.size > 0 || failed) && (
        <div className="batch" role="status">
          {job ? (
            <>
              <span>
                正在打包 {job[0]} / {job[1]}
              </span>
              <Button variant="outline" onClick={() => abort.current.abort()}>
                取消
              </Button>
            </>
          ) : failed ? (
            <>
              <span>下载中断，请检查网络或链接有效期</span>
              <Button onClick={() => setFailed(false)} variant="outline">
                关闭
              </Button>
            </>
          ) : (
            <>
              <button aria-label="取消选择" onClick={() => pick(new Set())}>
                <XIcon size={18} />
              </button>
              <span>
                已选 {selected.length} 项 <i>·</i> {bytes(totalSize(selected))}
              </span>
              <Button icon={DownloadSimpleIcon} variant="primary" onClick={() => save(selected)}>
                下载选中
              </Button>
            </>
          )}
        </div>
      )}
      {opened !== null && <Viewer files={visible} open={open} index={opened} />}
    </>
  );
}
createRoot(root).render(<Library {...libraryProps(payload)} />);
