import { useState } from "react";
import { Button } from "@cloudflare/kumo/components/button";
import { Input } from "@cloudflare/kumo/components/input";
import { CheckCircleIcon, ThumbsUpIcon, ThumbsDownIcon, MinusCircleIcon } from "@phosphor-icons/react";
import { ratings, optionsFor, quickReasons } from "../../../packages/a2ui/answer-rating.mjs";
const icons = { good: ThumbsUpIcon, partial: MinusCircleIcon, miss: ThumbsDownIcon };
export function AnswerRating({ initial, request }) {
  const [saved, setSaved] = useState(initial);
  const [draft, edit] = useState(initial ?? { rating: "", tags: [], note: "" });
  const [open, expand] = useState(!initial);
  const [busy, lock] = useState(false);
  const [error, fail] = useState("");
  function select(rating) {
    edit({ ...draft, rating, tags: draft.tags.filter((t) => optionsFor[rating].includes(t)) });
    fail("");
  }
  function toggle(t) {
    edit({ ...draft, tags: draft.tags.includes(t) ? draft.tags.filter((x) => x !== t) : [...draft.tags, t] });
  }
  async function submit() {
    if (busy || !draft.rating) return;
    lock(true);
    fail("");
    try {
      const next = await request("rate", draft);
      if (!next || next.rating !== draft.rating) throw Error();
      setSaved(next);
      edit(next);
      expand(false);
    } catch (e) {
      fail(
        e.status === 400
          ? "请去掉联系方式、链接或敏感信息。"
          : [401, 403, 428].includes(e.status)
            ? "当前登录已失效或无权评价，请刷新页面。"
            : "未能确认保存，请重试。",
      );
    } finally {
      lock(false);
    }
  }
  return (
    <section className="answer-rating" aria-label="回答评价">
      {!open ? (
        <div className="ar-row">
          <div className="ar-thanks" role="status">
            <CheckCircleIcon size={19} weight="fill" />
            已收到你的评价 · {ratings[saved.rating]}
          </div>
          <Button variant="ghost" size="sm" onClick={() => expand(true)}>
            修改评价
          </Button>
        </div>
      ) : (
        <>
          <div className="ar-row">
            <strong>这次回答怎么样？</strong>
            <div className="ar-picks" role="group" aria-label="评价选项">
              {Object.entries(ratings).map(([v, label]) => {
                const Icon = icons[v];
                return (
                  <Button
                    type="button"
                    key={v}
                    size="sm"
                    variant="outline"
                    aria-pressed={draft.rating === v}
                    disabled={busy}
                    onClick={() => select(v)}
                  >
                    <Icon size={16} weight={draft.rating === v ? "fill" : "regular"} />
                    {label}
                  </Button>
                );
              })}
            </div>
          </div>
          {draft.rating && (
            <div className="ar-extra">
              <div className="ar-tags" role="group" aria-label="原因，可多选">
                {optionsFor[draft.rating].map((t) => (
                  <button
                    type="button"
                    key={t}
                    disabled={busy}
                    aria-pressed={draft.tags.includes(t)}
                    onClick={() => toggle(t)}
                  >
                    {quickReasons[t]}
                  </button>
                ))}
              </div>
              <Input
                aria-label="补充说明"
                placeholder={
                  draft.rating === "good" ? "哪一点对你最有帮助？（选填）" : "还有什么希望助手改进？（选填）"
                }
                value={draft.note}
                disabled={busy}
                maxLength={200}
                onChange={(e) => edit({ ...draft, note: e.target.value })}
              />
              <div className="ar-row">
                <small>用于改进助手，请勿填写个人信息。</small>
                <div className="ar-picks">
                  {saved && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => {
                        edit(saved);
                        expand(false);
                        fail("");
                      }}
                    >
                      取消
                    </Button>
                  )}
                  <Button size="sm" variant="primary" disabled={busy} onClick={submit}>
                    {busy ? "提交中…" : saved ? "保存修改" : "提交评价"}
                  </Button>
                </div>
              </div>
              {error && <div role="alert">{error}</div>}
            </div>
          )}
        </>
      )}
    </section>
  );
}
