import { ResolvedBinding, getValue } from "@a2ui/web_core";
import { isAvatarUrl } from "./avatar-url.mjs";
import { withSurface, navigation } from "./surface.mjs";
export { renderSlackA2ui } from "./slack-ui.mjs";
export { pullRequestViews } from "./pr-view.mjs";
export { pullRequestNotice, issueCreatedView, issueResultView } from "./github-view.mjs";
export { saveView, loadView } from "./artifacts.mjs";

export async function renderA2ui(view, { image } = {}) {
  return withSurface(view, async (root, definitions) => {
    const render = async (node) => {
      if (!node || node.state !== "resolved") throw new Error("unresolved_a2ui_component");
      const p = getValue(node.props);
      switch (node.type) {
        case "Column":
          return (await Promise.all(p.children.map(render))).flat();
        case "Row":
          return [
            {
              tag: "column_set",
              flex_mode: "flow",
              horizontal_spacing: "8px",
              columns: (
                await Promise.all(
                  p.children.map(async (child) => ({
                    tag: "column",
                    width: child.type === "Image" ? "auto" : "weighted",
                    weight: 1,
                    vertical_align: "center",
                    elements: await render(child),
                  })),
                )
              ).filter((c) => c.elements.length),
            },
          ];
        case "Divider":
          return [{ tag: "hr" }];
        case "Text": {
          const text = p.text instanceof ResolvedBinding ? p.text.value : p.text;
          if (typeof text !== "string") throw new Error("unresolved_a2ui_text");
          return [
            {
              tag: "div",
              text: { tag: "plain_text", content: text, text_size: p.variant === "caption" ? "notation" : "normal" },
            },
          ];
        }
        case "Button": {
          const label = await render(p.child);
          if (label.length !== 1 || label[0].tag !== "div") throw new Error("unsupported_button_child");
          const raw = definitions.get(node.componentId).action.functionCall.args.url;
          const url = navigation(node.context.dataContext.resolveDynamicValue(raw));
          return [
            {
              tag: "button",
              type: p.variant === "primary" ? "primary" : "default",
              text: { tag: "plain_text", content: label[0].text.content },
              behaviors: [{ type: "open_url", default_url: url }],
            },
          ];
        }
        case "Image": {
          const url = p.url instanceof ResolvedBinding ? p.url.value : p.url;
          if (!isAvatarUrl(url)) throw Error("unsupported_avatar_url");
          const key = await image?.(url);
          if (!key) return [];
          if (!/^img_[\w-]+$/.test(key)) throw Error("invalid_image_key");
          const description = p.description instanceof ResolvedBinding ? p.description.value : p.description;
          return [
            {
              tag: "img",
              img_key: key,
              alt: { tag: "plain_text", content: description || "作者头像" },
              size: "small",
              scale_type: "crop_center",
              corner_radius: "50%",
              preview: false,
            },
          ];
        }
        default:
          throw new Error("unsupported_a2ui_component");
      }
    };
    return {
      schema: "2.0",
      config: { wide_screen_mode: true },
      header: { template: "blue", title: { tag: "plain_text", content: view.title } },
      body: { elements: await render(root) },
    };
  });
}
