import { ResolvedBinding, getValue } from "@a2ui/web_core";
import { isAvatarUrl } from "./avatar-url.mjs";
import { withSurface, navigation } from "./surface.mjs";
const value = (x) => (x instanceof ResolvedBinding ? x.value : x);
const chunks = (text, n = 2800) => {
  const chars = Array.from(text);
  return Array.from({ length: Math.ceil(chars.length / n) }, (_, i) => chars.slice(i * n, (i + 1) * n).join(""));
};
const plain = (text) =>
  chunks(text).map((text) => ({ type: "section", text: { type: "plain_text", text, emoji: false } }));
function cells(line) {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/(?<!\\)\|$/, "")
    .split(/(?<!\\)\|/)
    .map((x) => x.trim().replace(/\\\|/g, "|"));
}
function textBlocks(text) {
  const lines = text.split("\n"),
    out = [];
  let pending = [],
    fenced = false;
  const flush = () => {
    if (pending.join("\n").trim()) out.push(...plain(pending.join("\n").trim()));
    pending = [];
  };
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*(```|~~~)/.test(lines[i])) fenced = !fenced;
    const head = cells(lines[i]),
      sep = i + 1 < lines.length ? cells(lines[i + 1]) : [];
    if (
      !fenced &&
      lines[i].includes("|") &&
      head.length === sep.length &&
      sep.length > 1 &&
      sep.every((x) => /^:?-{3,}:?$/.test(x))
    ) {
      flush();
      const rows = [head];
      i++;
      while (i + 1 < lines.length && lines[i + 1].includes("|") && cells(lines[i + 1]).length === head.length)
        rows.push(cells(lines[++i]));
      if (rows.length <= 100 && head.length <= 20 && rows.flat().join("").length <= 10000) {
        out.push({
          type: "table",
          column_settings: sep.map((x) => ({
            is_wrapped: true,
            align: x.endsWith(":") ? (x.startsWith(":") ? "center" : "right") : "left",
          })),
          rows: rows.map((row) => row.map((text) => ({ type: "raw_text", text }))),
        });
      } else
        out.push(
          ...plain(
            rows
              .slice(1)
              .map((row) => head.map((h, j) => `${h}：${row[j]}`).join("；"))
              .join("\n"),
          ),
        );
    } else pending.push(lines[i]);
  }
  flush();
  return out;
}
export async function renderSlackA2ui(view) {
  return withSurface(view, async (root, definitions) => {
    const render = async (node) => {
      if (!node || node.state !== "resolved") throw Error("unresolved_a2ui_component");
      const p = getValue(node.props);
      switch (node.type) {
        case "Column":
        case "Row":
          return (await Promise.all(p.children.map(render))).flat();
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
          const url = navigation(
            node.context.dataContext.resolveDynamicValue(
              definitions.get(node.componentId).action.functionCall.args.url,
            ),
          );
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
