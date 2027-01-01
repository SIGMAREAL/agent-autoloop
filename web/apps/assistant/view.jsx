import { useEffect, useState, useRef, lazy, Suspense } from "react";
import { PageState, useTheme } from "@maozai/ui";
import { Document } from "@maozai/templates/document";
import { resolveDocument } from "@maozai/a2ui/document";
import { installDesign, pageResolver } from "@maozai/a2ui";
import { Button } from "@cloudflare/kumo/components/button";

const Controls = lazy(() => import("@maozai/templates/controls"));
const resolveControls = pageResolver(location.origin, "controls");
const Report = lazy(() => import("@maozai/templates/report"));
const resolve = pageResolver(location.origin, "operations");
export function View({ request }) {
  const theme = useTheme();
  const [screen, show] = useState(null),
    [error, fail] = useState(null),
    [login, setLogin] = useState(null),
    [busy, setBusy] = useState(false);
  const seq = useRef(0),
    last = useRef({}),
    timer = useRef(),
    scroll = useRef(false);
  function problem(err) {
    fail(err.status || 503);
    show(null);
    setLogin(null);
    clearTimeout(timer.current);
  }
  async function load(edits = last.current, drill = false) {
    const n = ++seq.current;
    setBusy(true);
    try {
      const data = await request("view", edits);
      if (seq.current !== n) return;
      const blocks = data.control
        ? await resolveControls(data.surface)
        : data.document
          ? await resolveDocument(data)
          : await resolve(data.surface);
      if (seq.current !== n) return;
      installDesign(data.surface.createSurface.surfaceId);
      document.title = data.control
        ? blocks.AccessMatrix
          ? "猫在助手 · 权限管理"
          : blocks.Notice?.kind === "business"
            ? "猫在助手 · 后台变更"
            : "猫在助手 · 邀请码"
        : data.document
          ? "猫在助手 · 会话详情"
          : "猫在运营 · 实时分析";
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
    const screenReady = () =>
      document.querySelector("main.canvas:not(.document), main[data-live]") && !document.querySelector(".loading");
    const iv = setInterval(tick, 120000);
    const hide = () => {
      if (document.hidden) return;
      if (screenReady()) load();
    };
    document.addEventListener("visibilitychange", hide);
    const restore = (e) => {
      if (e.persisted) load();
    };
    window.addEventListener("pageshow", restore);
    return () => {
      clearInterval(iv);
      window.removeEventListener("pageshow", restore);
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
  if (!screen) {
    const sign = [401, 403, 410].includes(error);
    const info = {
      428: "请回到原对话，点卡片里的「查看详情」或「查看或修改详情」。只有你可以打开这次操作。",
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
      <PageState
        name="助手"
        title={
          !error
            ? "正在读取最新数据"
            : login
              ? "请在飞书确认登录"
              : error === 428
                ? "请从原对话打开"
                : error === 403
                  ? "没有查看权限"
                  : sign
                    ? "登录后查看"
                    : error === 404
                      ? "未找到视图"
                      : "暂时无法加载"
        }
        description={
          login
            ? "仅授权你本人发起的登录。请核对以下验证码，确认后回到此页。"
            : info[error] || (error ? "数据源暂不可用，请稍后刷新。" : "正在核验访问权限。")
        }
      >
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
      </PageState>
    );
  }
  if (screen.control)
    return (
      <Suspense fallback={<PageState name="助手" title="正在载入管理页" />}>
        <Controls
          {...{ screen, theme, logout, busy, load }}
          answer={async (edits) => {
            const n = ++seq.current;
            setBusy(true);
            try {
              const data = await request("answer", edits);
              const blocks = await resolveControls(data.surface);
              if (n === seq.current) show({ ...data, blocks });
            } catch (e) {
              if (n === seq.current) {
                if (e.status === 409) await load({});
                else if ([401, 403].includes(e.status)) problem(e);
                throw e;
              }
            } finally {
              if (n === seq.current) setBusy(false);
            }
          }}
        />
      </Suspense>
    );
  if (screen.document)
    return (
      <Document
        key={screen.title}
        screen={screen}
        theme={theme}
        logout={logout}
        busy={busy}
        authorizeExport={async () => {
          try {
            const fresh = await request("view", {});
            if (JSON.stringify(fresh.surface) === JSON.stringify(screen.surface)) return true;
            await load();
            return false;
          } catch (e) {
            problem(e);
            return false;
          }
        }}
        submit={async (edits) => {
          const n = ++seq.current;
          setBusy(true);
          try {
            await request("answer", edits);
            if (n === seq.current) await load();
          } catch (e) {
            if (n === seq.current) {
              if (e.status === 409) await load();
              else if ([401, 403].includes(e.status)) problem(e);
              else throw e;
            }
          } finally {
            if (n === seq.current) setBusy(false);
          }
        }}
      />
    );
  return (
    <Suspense fallback={<PageState name="助手" title="正在载入报表" />}>
      <Report
        {...{ screen, theme, logout, busy, load, problem }}
        edits={last.current}
        saveView={(edits) => request("save", edits)}
      />
    </Suspense>
  );
}
