import { useEffect, useState } from "react";
import { PageState } from "@maozai/ui";
import { Button } from "@cloudflare/kumo/components/button";
import { CopyIcon, CheckIcon } from "@phosphor-icons/react";

export function PairBrowser({ request, onReady }) {
  const [code, setCode] = useState("");
  const [message, setMessage] = useState("");
  const [problem, fail] = useState("");
  const [retry, restart] = useState(0);
  useEffect(() => {
    let closed = false,
      timer,
      waiting = false;
    document.title = "猫在助手 · 配对浏览器";
    setMessage("");
    setCode("");
    fail("");
    async function check(first = false) {
      if (closed || waiting) return;
      waiting = true;
      clearTimeout(timer);
      try {
        const res = await request(first ? "pair" : "pair_poll");
        if (closed) return;
        if (res?.paired) {
          closed = true;
          onReady();
          return;
        }
        if (first) {
          if (!res?.code) throw Error();
          setCode(res.code);
        }
        timer = setTimeout(() => check(), 3000);
      } catch (e) {
        if (closed) return;
        closed = true;
        fail(
          e.status === 410
            ? "配对码已过期，请重新获取。"
            : e.status === 429
              ? "尝试次数较多，请稍后再试。"
              : e.status === 403
                ? "当前授权无法完成配对，请检查 Dot 中猫在助手的连接。"
                : "暂时连不上猫在助手，请重试。",
        );
      } finally {
        waiting = false;
      }
    }
    const resume = () => {
      if (!document.hidden) check();
    };
    document.addEventListener("visibilitychange", resume);
    check(true);
    return () => {
      closed = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [request, retry]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(
        "请用猫在助手的 pair_browser 配对我当前的浏览器，配对码 " + code + "。只配对，不提交业务操作。",
      );
      setMessage("已复制，发给 Dot 即可");
    } catch {
      setMessage("请长按复制配对码");
    }
  }
  return (
    <PageState
      name="助手"
      title="配对这台浏览器"
      description={problem || "把配对码发到给你链接的 Dot 对话里。配对后，本页会自动显示详情。"}
    >
      {problem ? (
        <Button variant="primary" onClick={() => restart((n) => n + 1)}>
          重新获取配对码
        </Button>
      ) : code ? (
        <>
          <div className="dot-code">{code}</div>
          <Button variant="primary" onClick={copy}>
            {message.startsWith("已复制") ? <CheckIcon size={16} /> : <CopyIcon size={16} />}
            <span aria-live="polite">{message || "复制配对消息"}</span>
          </Button>
          <p className="copy">
            配对码 5 分钟内有效。仅在自己的设备上配对，浏览器会记住你 30 天。配对不会提交任何操作。
          </p>
        </>
      ) : (
        <p>正在获取配对码…</p>
      )}
    </PageState>
  );
}
