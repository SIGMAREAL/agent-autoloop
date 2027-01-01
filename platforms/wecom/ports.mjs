import { markdownPayload, requireZeroCode } from "../core/webhook.ts";
import { resolveCard, getValue, value } from "../../packages/a2ui/resolve.mjs";
import { splitText, planTable } from "../../packages/a2ui/tables.mjs";
const plain = (text) => text.replace(/[<>\[\]()\\*_~\x60]/g, "\\$&");
function readable(text) {
  const lines = [];
  splitText(text, (part) => {
    if (part.lines) lines.push(...part.lines);
    else {
      const { rows, headers } = planTable(part);
      for (const row of rows) lines.push(row.map((v, i) => headers[i] + "：" + v).join(" · "));
    }
  });
  return lines.join("\n");
}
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
    const message = nodes
      .filter((n) => n.type === "Text")
      .map((n) => readable(value(getValue(n.props).text)))
      .join("\n");
    const metrics = nodes.find((n) => n.type === "MetricStrip");
    if (metrics) {
      if (!url) throw Error("report_link_required");
      const {
        items: [first, ...others],
        subtitle,
      } = value(getValue(metrics.props).payload);
      return {
        msgtype: "template_card",
        template_card: {
          card_type: "text_notice",
          source: { desc: "Petwins 数据", desc_color: 3 },
          sub_title_text: subtitle,
          main_title: { title: view.title, desc: message },
          emphasis_content: { title: String(first.value), desc: first.label },
          horizontal_content_list: others.map((m) => ({ keyname: m.label, value: String(m.value) })),
          card_action: { type: 1, url },
          jump_list: [{ type: 1, title: "打开用户分析后台", url }],
        },
      };
    }
    const content = "**" + plain(view.title) + "**\n" + plain(message) + (url ? "\n[打开后台](" + url + ")" : "");
    return markdownPayload(content);
  });
}
export function validateTarget(target) {
  if (
    typeof target !== "string" ||
    !/^https:\/\/qyapi\.weixin\.qq\.com\/cgi-bin\/webhook\/send\?key=[a-zA-Z0-9_-]+$/.test(target)
  )
    throw Error("invalid_webhook");
}
export async function post(target, view, url, send = fetch) {
  validateTarget(target);
  const body = JSON.stringify(await render(view, url));
  try {
    const response = await send(target, {
      method: "POST",
      body,
      headers: { "Content-Type": "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });
    await requireZeroCode(response);
    return;
  } catch (e) {
    if (e.rejected) throw Object.assign(Error("notification_rejected"), { rejected: true });
  }
  throw Error("notification_unconfirmed");
}
