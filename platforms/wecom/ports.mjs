import { resolveCard, getValue, value } from "../../packages/a2ui/resolve.mjs";
const plain = (text) => text.replace(/[<>\[\]()\\*_~\x60]/g, "\\$&");
export async function render(view, url) {
  return resolveCard(view, undefined, ({ root, surface }) => {
    const nodes = getValue(root.props).children;
    const text = nodes.find((n) => n.type === "Text");
    if (
      !text ||
      !["reply", "operations"].includes(surface.surfaceId) ||
      nodes.some((n) => !["MetricStrip", "Text"].includes(n.type))
    )
      throw Error("unsupported_notification");
    const message = value(getValue(text.props).text);
    const metrics = nodes.find((n) => n.type === "MetricStrip");
    if (metrics) {
      if (!url) throw Error("report_link_required");
      const [first, ...others] = value(getValue(metrics.props).payload).items;
      return {
        msgtype: "template_card",
        template_card: {
          card_type: "text_notice",
          main_title: { title: view.title, desc: message },
          emphasis_content: { title: String(first.value), desc: first.label },
          horizontal_content_list: others.map((m) => ({ keyname: m.label, value: String(m.value) })),
          card_action: { type: 1, url },
          jump_list: [{ type: 1, title: "打开后台", url }],
        },
      };
    }
    const content = "**" + plain(view.title) + "**\n" + plain(message) + (url ? "\n[打开后台](" + url + ")" : "");
    if (Buffer.byteLength(content) > 2048) throw Error("notification_too_large");
    return { msgtype: "markdown", markdown: { content } };
  });
}
export async function post(target, view, url, send = fetch) {
  if (
    typeof target !== "string" ||
    !/^https:\/\/qyapi\.weixin\.qq\.com\/cgi-bin\/webhook\/send\?key=[a-zA-Z0-9_-]+$/.test(target)
  )
    throw Error("invalid_webhook");
  const body = JSON.stringify(await render(view, url));
  try {
    const response = await send(target, {
      method: "POST",
      body,
      headers: { "Content-Type": "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });
    if (response.ok && (await response.json()).errcode === 0) return;
  } catch {}
  throw Error("notification_unconfirmed");
}
