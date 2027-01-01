import { navigation } from "@agent-autoloop/a2ui/resolve";
import { isAvatarUrl } from "@agent-autoloop/a2ui/avatar-url";
import { imageKey } from "./upload.mjs";

const column = (width, element) => ({
  tag: "column",
  width,
  ...(width === "weighted" ? { weight: 1 } : {}),
  vertical_align: "center",
  elements: [element],
});
const label = (content) => ({ tag: "div", text: { tag: "plain_text", content, text_size: "notation" } });

const statusTags = new Map([
  ["待合并", "green"],
  ["草稿", "blue"],
  ["已关闭", "grey"],
]);
function statusTag(status) {
  const color = statusTags.get(status);
  if (!color) throw Error("invalid_pr_status");
  return { tag: "markdown", content: `<text_tag color='${color}'>${status}</text_tag>` };
}

export async function digestCard(title, { items, digest }, image) {
  const rows = await Promise.all(
    items.map(async (item) => {
      const url = navigation(item.url);
      if (!Number.isSafeInteger(item.number) || !url.endsWith("/pull/" + item.number)) throw Error("invalid_pr");
      const key = isAvatarUrl(item.avatarUrl) ? await image?.(item.avatarUrl) : null;
      const columns = [
        column("auto", { tag: "markdown", content: "[#" + item.number + "](" + url + ")" }),
        column("weighted", label(item.badge)),
        column(
          "auto",
          imageKey(key)
            ? {
                tag: "img",
                img_key: key,
                alt: { tag: "plain_text", content: item.login },
                size: "24px 24px",
                corner_radius: "50%",
                scale_type: "crop_center",
                preview: false,
              }
            : label("👤"),
        ),
        column("weighted", label(item.login)),
        column("auto", statusTag(item.status)),
      ];
      // A trailing column loses the entire subject on narrow Feishu clients.
      return [
        { tag: "column_set", flex_mode: "none", horizontal_spacing: "6px", columns },
        { tag: "div", text: { tag: "plain_text", content: item.subject, text_size: "normal" } },
      ];
    }),
  );
  const footer = {
    tag: "button",
    type: "default",
    text: {
      tag: "plain_text",
      content: digest.count > rows.length ? "查看全部开发动态（本批 " + digest.count + " 条）" : "查看全部开发动态",
    },
    behaviors: [{ type: "open_url", default_url: navigation(digest.url) }],
  };
  const card = {
    schema: "2.0",
    config: { wide_screen_mode: true, update_multi: true, enable_forward: false },
    header: {
      template: "blue",
      title: { tag: "plain_text", content: rows.length ? title : "开发动态 · 本批 PR 已全部合并" },
    },
    body: {
      vertical_spacing: "6px",
      elements: [...rows.flatMap((row, i) => (i ? [{ tag: "hr" }, ...row] : row)), footer],
    },
  };
  if (Buffer.byteLength(JSON.stringify(card)) > 30000) throw Error("digest_too_large");
  return card;
}
