import { digestCard } from "./digest.mjs";
export * from "@agent-autoloop/a2ui";
import { renderBlock } from "./blocks.mjs";
import { imageKey } from "./upload.mjs";
import { ResolvedBinding, getValue } from "@a2ui/web_core";
import { isAvatarUrl } from "@agent-autoloop/a2ui/avatar-url";
import { renderReportText, tablePreview } from "./tables.mjs";

import { resolveCard, navigation, value, destinationOf } from "@agent-autoloop/a2ui/resolve";
import { documentLink } from "@agent-autoloop/a2ui/pages";
import { tones, gap } from "@agent-autoloop/a2ui/design";
export async function renderA2ui(view, { media, image, form, tone = "info", update = false, page } = {}) {
  return resolveCard(view, form, async ({ root, surface, modules, isForm, used }) => {
    if (surface.surfaceId === "github" && surface.dataModel?.digest)
      return digestCard(view.title, surface.dataModel, image);
    const link = documentLink(view, page);
    const preview = link && !isForm ? tablePreview() : undefined;
    const decorations = new Set();
    const definitions = new Map(surface.components.map((c) => [c.id, c]));
    let tables = 0;
    const plain = (content) => ({ tag: "plain_text", content });

    const linkButton = (label, url, type = "default") => ({
      tag: "button",
      type,
      text: plain(label),
      behaviors: [{ type: "open_url", default_url: url }],
    });
    const render = async (node, allowTables = true, inForm = false) => {
      if (!node || node.state !== "resolved") throw new Error("unresolved_a2ui_component");
      const p = getValue(node.props);
      if (modules.includes(node.type)) {
        if (!allowTables || inForm) throw Error("invalid_block_position");
        if (node.type === "DataTable" && ++tables > 5) throw Error("invalid_table_count");
        const block = await renderBlock(node.type, value(p.payload), media, surface);
        if (
          !surface.dataModel?.inline &&
          surface.surfaceId === "operations" &&
          !["Decision", "DataTable"].includes(node.type)
        )
          for (const element of block) decorations.add(element);
        return block;
      }
      switch (node.type) {
        case "Column":
          return (await Promise.all(p.children.map((child) => render(child, allowTables, inForm)))).flat();
        case "Row":
          return [
            {
              tag: "column_set",
              flex_mode: "flow",
              horizontal_spacing: gap,
              columns: (
                await Promise.all(
                  p.children.map(async (child) => ({
                    tag: "column",
                    width: child.type === "Image" ? "auto" : "weighted",
                    weight: 1,
                    vertical_align: "center",
                    elements: await render(child, false),
                  })),
                )
              ).filter((c) => c.elements.length),
            },
          ];
        case "Modal": {
          const [trigger] = await render(p.trigger, false);
          if (trigger?.tag !== "div") throw Error("unsupported_a2ui_trigger");
          return [
            {
              tag: "collapsible_panel",
              expanded: false,
              header: {
                title: plain(trigger.text.content),
                icon: { tag: "standard_icon", token: "down-small-ccm_outlined" },
                icon_position: "right",
                icon_expanded_angle: 180,
              },
              elements: await render(p.content, false),
            },
          ];
        }
        case "Card": {
          if (inForm || !form) throw Error("unsupported_a2ui_form");
          return [{ tag: "form", name: form.name, elements: await render(p.child, false, true) }];
        }
        case "TextField":
        case "ChoicePicker": {
          if (!inForm) throw Error("unsupported_a2ui_form");
          const field = { name: node.componentId, placeholder: plain(value(p.label)) };
          if (node.type === "TextField") return [{ tag: "input", ...field, max_length: 200 }];
          if (p.variant === "multipleSelection") throw Error("unsupported_a2ui_choice");
          return [
            {
              tag: "select_static",
              ...field,
              options: p.options.map((o) => ({ value: o.value, text: plain(value(o.label)) })),
            },
          ];
        }
        case "Divider":
          return [{ tag: "hr" }];
        case "Text": {
          const text = p.text instanceof ResolvedBinding ? p.text.value : p.text;
          if (typeof text !== "string") throw new Error("unresolved_a2ui_text");
          if (allowTables && !surface.dataModel?.control)
            return renderReportText(
              text,
              p.variant === "caption" ? "notation" : "normal",
              () => tables < 5 && ++tables,
              preview?.take,
            );
          return [
            {
              tag: "div",
              text: { tag: "plain_text", content: text, text_size: p.variant === "caption" ? "notation" : "normal" },
            },
          ];
        }
        case "Button": {
          const label = await render(p.child, false);
          if (label.length !== 1 || label[0].tag !== "div") throw new Error("unsupported_button_child");
          const event = definitions.get(node.componentId)?.action?.event;
          if (event) {
            if (!inForm) throw Error("unsupported_a2ui_form");
            return [
              {
                tag: "button",
                form_action_type: "submit",
                name: event.name,
                type: p.variant === "primary" ? "primary" : "default",
                text: plain(label[0].text.content),
              },
            ];
          }
          const url = destinationOf(node, definitions.get(node.componentId), surface.surfaceId);
          return [linkButton(label[0].text.content, url, p.variant === "primary" ? "primary" : "default")];
        }
        case "Image": {
          const url = p.url instanceof ResolvedBinding ? p.url.value : p.url;
          const reference = surface.surfaceId === "operations" && url === "urn:petwins:creation-reference";
          const avatar = surface.surfaceId === "operations" && url === "urn:petwins:account-avatar";
          if (!avatar && !reference && !isAvatarUrl(url)) throw Error("unsupported_avatar_url");
          const key = await image?.(url);
          if (!key) return avatar ? [{ tag: "div", text: plain("🐾") }] : [];
          if (!imageKey(key)) throw Error("invalid_image_key");
          const description = p.description instanceof ResolvedBinding ? p.description.value : p.description;
          return [
            {
              tag: "img",
              img_key: key,
              alt: { tag: "plain_text", content: description || "作者头像" },
              size: "small",
              scale_type: "crop_center",
              corner_radius: reference ? "8px" : "50%",
              preview: reference,
            },
          ];
        }
        default:
          throw new Error("unsupported_a2ui_component");
      }
    };
    const card = {
      schema: "2.0",
      config: {
        wide_screen_mode: true,
        ...(update ? { update_multi: true } : {}),
        ...(isForm || surface.dataModel?.control || used.has("Gallery") ? { enable_forward: false } : {}),
      },
      header: { template: tones[tone][0], title: { tag: "plain_text", content: view.title } },
      body: { elements: await render(root) },
    };
    if (link)
      card.body.elements.push(linkButton(preview?.label(link.label) ?? link.label, navigation(link.url), "primary"));
    // Keep the full paginated details and destination when a chart would exceed the Feishu patch budget.
    if (decorations.size && Buffer.byteLength(JSON.stringify(card)) > 30000)
      card.body.elements = card.body.elements.filter((e) => !decorations.has(e));
    if (surface.dataModel?.inline && Buffer.byteLength(JSON.stringify(card)) > 30000)
      throw Error("inline_answer_too_large");
    return card;
  });
}
