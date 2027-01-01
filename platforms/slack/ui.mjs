import { isAvatarUrl } from "@agent-autoloop/a2ui/avatar-url";
import { resolveCard, value, destinationOf, getValue } from "@agent-autoloop/a2ui/resolve";
import { splitText, planTable, compactTable } from "@agent-autoloop/a2ui/tables";
const chunks = (text, n = 2800) => {
  const chars = Array.from(text);
  return Array.from({ length: Math.ceil(chars.length / n) }, (_, i) => chars.slice(i * n, (i + 1) * n).join(""));
};
const plain = (text) =>
  chunks(text).map((text) => ({ type: "section", text: { type: "plain_text", text, emoji: false } }));
function textBlocks(text) {
  const out = [];
  splitText(text, ({ lines, headers: head, separators: sep, rows: data }) => {
    if (lines) {
      const t = lines.join("\n").trim();
      if (t) out.push(...plain(t));
      return;
    }
    const { headers, rows: body, columns } = compactTable(planTable({ headers: head, rows: data, separators: sep }));
    const rows = [headers, ...body];
    if (rows.length <= 100 && headers.length <= 5 && rows.flat().join("").length <= 10000) {
      out.push({
        type: "table",
        column_settings: columns.map((x) => ({
          is_wrapped: true,
          align: x.align,
        })),
        rows: rows.map((row) => row.map((text) => ({ type: "raw_text", text }))),
      });
    } else
      out.push(
        ...plain(
          rows
            .slice(1)
            .map((row) => headers.map((h, j) => `${h}：${row[j]}`).join("；"))
            .join("\n"),
        ),
      );
  });
  return out;
}
export async function renderSlackA2ui(view) {
  return resolveCard(view, undefined, async ({ root, surface }) => {
    const definitions = new Map(surface.components.map((c) => [c.id, c]));
    const render = async (node) => {
      if (!node || node.state !== "resolved") throw Error("unresolved_a2ui_component");
      const p = getValue(node.props);
      switch (node.type) {
        case "Column":
        case "Row":
          return (await Promise.all(p.children.map(render))).flat();
        case "MetricStrip":
        case "Ranking":
        case "Trend":
        case "Funnel": {
          const data = value(p.payload);
          return plain(
            [data.label, ...(data.items ?? data.values).map((m) => m.label + "  " + m.value + (m.unit ?? ""))]
              .filter(Boolean)
              .join("\n"),
          );
        }
        case "Text": {
          const text = value(p.text);
          if (typeof text !== "string") throw Error("unresolved_a2ui_text");
          return textBlocks(text);
        }
        case "Divider":
          return [{ type: "divider" }];
        case "Image": {
          const url = value(p.url);
          if (!isAvatarUrl(url)) throw Error("unsupported_avatar_url");
          return [
            { type: "image", image_url: url, alt_text: String(value(p.description) || "作者头像").slice(0, 2000) },
          ];
        }
        case "Button": {
          const label = await render(p.child);
          if (label.length !== 1 || label[0].type !== "section") throw Error("unsupported_button_child");
          const url = destinationOf(node, definitions.get(node.componentId));
          if (!url.startsWith("https://github.com/")) throw Error("unsupported_url");
          const text = label[0].text.text;
          if (Array.from(text).length > 75) throw Error("slack_button_label_too_long");
          return [
            {
              type: "actions",
              elements: [
                {
                  type: "button",
                  text: { type: "plain_text", text, emoji: false },
                  url,
                  ...(p.variant === "primary" ? { style: "primary" } : {}),
                },
              ],
            },
          ];
        }
        default:
          throw Error("unsupported_a2ui_component");
      }
    };
    return {
      text: view.title,
      blocks: [
        {
          type: "header",
          text: { type: "plain_text", text: Array.from(view.title).slice(0, 150).join(""), emoji: false },
        },
        ...(await render(root)),
      ],
      unfurl_links: false,
      unfurl_media: false,
    };
  });
}
