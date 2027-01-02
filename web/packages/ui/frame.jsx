import React, { useState, useEffect, useRef } from "react";
import { Button } from "@cloudflare/kumo/components/button";
import { Input } from "@cloudflare/kumo/components/input";
import { LayerCard } from "@cloudflare/kumo/components/layer-card";
import { SunIcon, MoonIcon, SignOutIcon, LinkIcon, CheckIcon, XIcon } from "@phosphor-icons/react";
import { brandIcon } from "./brand.mjs";
export { brandIcon };
export function useTheme() {
  const [dark, setDark] = useState(() => {
    try {
      return localStorage.getItem("maozai.theme") === "dark";
    } catch {
      return false;
    }
  });
  useEffect(() => {
    const mode = dark ? "dark" : "light";
    document.documentElement.dataset.mode = mode;
    try {
      localStorage.setItem("maozai.theme", mode);
    } catch {}
  }, [dark]);
  return { dark, setDark };
}
function Brand({ name }) {
  return (
    <div className="brand">
      <img src={brandIcon} width="31" height="31" alt="" />
      猫在{name}
    </div>
  );
}
export function PageState({ name, title, description, children }) {
  return (
    <div className="page-state">
      <LayerCard className="page-status">
        <Brand name={name} />
        <div>
          <h1>{title}</h1>
          <p>{description}</p>
        </div>
        {children}
      </LayerCard>
    </div>
  );
}
export function Header({ name, theme, logout, actions, children }) {
  const { dark, setDark } = theme;
  return (
    <header className="mast">
      <div className="canvas bar">
        <Brand name={name} />
        {children}
        <div className="actions">
          {actions}
          <Button aria-label="切换明暗主题" variant="ghost" shape="square" onClick={() => setDark(!dark)}>
            {dark ? <SunIcon size={18} /> : <MoonIcon size={18} />}
          </Button>
          {logout && (
            <Button variant="ghost" shape="square" title="退出登录" aria-label="退出登录" onClick={logout}>
              <SignOutIcon size={17} />
            </Button>
          )}
        </div>
      </div>
    </header>
  );
}
export function Share({ getLink, label = "复制链接", success = "已复制", busy = false, id }) {
  const [manual, show] = useState(""),
    [status, set] = useState(""),
    [pending, wait] = useState(false),
    timer = useRef();
  useEffect(() => () => clearTimeout(timer.current), []);
  async function copy() {
    wait(true);
    show("");
    clearTimeout(timer.current);
    try {
      const url = getLink ? await getLink() : location.origin + location.pathname;
      if (!url) throw Error();
      try {
        await navigator.clipboard.writeText(url);
        set(success);
      } catch {
        show(url);
        set("手动复制");
      }
    } catch {
      set("请重试");
    } finally {
      wait(false);
      timer.current = setTimeout(() => set(""), 2600);
    }
  }
  return (
    <div className="page-share">
      <Button
        id={id}
        variant={getLink ? "primary" : "outline"}
        aria-label={getLink ? label : "复制分享链接"}
        disabled={busy || pending}
        onClick={copy}
      >
        {status === success ? <CheckIcon size={16} /> : <LinkIcon size={16} />}
        <span aria-live="polite">{status || label}</span>
      </Button>
      {manual && (
        <div className="page-manual">
          <Input readOnly aria-label="长按复制链接" onFocus={(e) => e.target.select()} autoFocus value={manual} />
          <Button variant="ghost" aria-label="关闭" shape="square" onClick={() => show("")}>
            <XIcon />
          </Button>
        </div>
      )}
    </div>
  );
}

export { AnswerRating } from "./answer-rating.jsx";
