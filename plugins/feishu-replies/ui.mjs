export { mediaType, previewLimit } from "./media-types.mjs";
import { Catalog, DynamicValueSchema } from "@a2ui/web_core/v1_0";
import { z } from "zod";
import { templateFor, tones, gap, cardModules, cardCatalogId, moduleDefinitions } from "./design.mjs";
import { renderBlock } from "./blocks.mjs";
export { compose, metrics, unit } from "./design.mjs";
import { imageKey } from "./upload.mjs";
export { reportSections, messageView, resourceView, reportView, withReportLink } from "./design.mjs";
import { MessageProcessor, NodeResolver, ResolvedBinding, getValue } from "@a2ui/web_core";
import { basicCatalog } from "@a2ui/web_core/catalogs/basic/v1";
import { isAvatarUrl } from "./avatar-url.mjs";
import { renderReportText } from "./tables.mjs";
export { pullRequestViews } from "./pr-view.mjs";
export { pullRequestNotice, issueCreatedView, issueResultView } from "./github-view.mjs";
export { saveView, loadView } from "./artifacts.mjs";

const extended = new Catalog(
  cardCatalogId,
  "1.0",
  [...basicCatalog.components.values(), ...moduleDefinitions(Object.values(cardModules).flat(), z, DynamicValueSchema)],
  [...basicCatalog.functions.values()],
);
const supported = new Set(["Column", "Row", "Text", "Divider", "Button", "Image", "Modal"]);
function navigation(url) {
  if (typeof url === "string" && /^https:\/\/maozai-ops\.zhuyuxiang2xpi\.workers\.dev\/v\/[a-f0-9]{64}$/.test(url))
    return url;
  if (
    typeof url === "string" &&
    /^https:\/\/(?:[a-z0-9-]+\.)*(?:feishu\.cn|larksuite\.com)\/sheets\/[A-Za-z0-9]{10,128}$/.test(url)
  )
    return url;
  if (
    typeof url === "string" &&
    /^https:\/\/maozai-assets-api\.zhuyuxiang2xpi\.workers\.dev\/s\/[A-Za-z0-9_-]{43}(?:\/[0-9]{1,5})?$/.test(url)
  )
    return url;
  if (
    typeof url !== "string" ||
    !/^https:\/\/github\.com\/(?:apps\/[A-Za-z0-9-]{1,100}|[A-Za-z0-9][A-Za-z0-9-]{0,38}(?:\/[A-Za-z0-9_.-]{1,100}\/(?:(?:pull|issues)\/[1-9]\d*(?:#issuecomment-[1-9]\d*)?|pulls))?)$/.test(
      url,
    )
  )
    throw new Error("unsupported_url");
  return url;
}
function literalOrPath(value) {
  return (
    typeof value === "string" ||
    (value && typeof value === "object" && Object.keys(value).length === 1 && typeof value["@path"] === "string")
  );
}

// This is a snapshot adapter, not a second A2UI interpreter. Official Core owns protocol validation and binding scopes.
export async function renderA2ui(view, { media, image, form, tone = "info", update = false } = {}) {
  const message = view?.messages?.[0],
    surface = message?.createSurface;
  if (
    typeof view?.title !== "string" ||
    view.title.length > 200 ||
    view.messages.length !== 1 ||
    message.version !== "1.0" ||
    !surface ||
    ![basicCatalog.id, cardCatalogId].includes(surface.catalogId) ||
    !Array.isArray(surface.components) ||
    surface.components.length > 500
  )
    throw new Error("unsupported_a2ui_surface");
  const isForm = templateFor(surface.surfaceId).name === "Form";
  if (form && !isForm) throw Error("unsupported_a2ui_form");
  const modules = surface.catalogId === cardCatalogId ? cardModules[surface.surfaceId] || [] : [];
  const used = new Set();
  for (const c of surface.components) {
    if (modules.includes(c.component)) {
      if (used.has(c.component) || c.payload?.["@path"] !== "/" + c.component) throw Error("invalid_card_block");
      used.add(c.component);
      continue;
    }
    if (form && c.component === "Card" && c.id === form.name) continue;
    if (
      form &&
      ["TextField", "ChoicePicker"].includes(c.component) &&
      form.fields.includes(c.id) &&
      c.value?.["@path"] === "/" + form.name + "/" + c.id
    )
      continue;
    if (!supported.has(c.component)) throw new Error("unsupported_a2ui_component");
    if (c.component === "Text" && !literalOrPath(c.text)) throw new Error("unsupported_a2ui_binding");
    if (c.component === "Image" && (c.variant !== "avatar" || !literalOrPath(c.url)))
      throw new Error("unsupported_a2ui_image");
    if (c.component === "Button") {
      if (
        form &&
        c.action?.event &&
        form.actions.includes(c.action.event.name) &&
        Object.keys(c.action.event).length === 1
      )
        continue;
      const call = c.action?.functionCall;
      if (
        Object.keys(c.action).length !== 1 ||
        call?.["@call"] !== "openUrl" ||
        Object.keys(call).some((k) => !["@call", "args"].includes(k)) ||
        Object.keys(call.args || {}).length !== 1 ||
        !literalOrPath(call.args?.url)
      )
        throw new Error("unsupported_a2ui_action");
    }
  }
  const processor = new MessageProcessor([basicCatalog, extended], undefined, { version: "v1.0" });
  let resolver;
  try {
    await processor.processMessages(view.messages);
    resolver = new NodeResolver(processor.model.getSurface(surface.surfaceId));
    const decorations = new Set();
    const definitions = new Map(surface.components.map((c) => [c.id, c]));
    let tables = 0;
    const plain = (content) => ({ tag: "plain_text", content });
    const value = (v) => (v instanceof ResolvedBinding ? v.value : v);
    const render = async (node, allowTables = true, inForm = false) => {
      if (!node || node.state !== "resolved") throw new Error("unresolved_a2ui_component");
      const p = getValue(node.props);
      if (modules.includes(node.type)) {
        if (!allowTables || inForm) throw Error("invalid_block_position");
        const block = await renderBlock(node.type, value(p.payload), media, surface);
        if (surface.surfaceId === "operations") for (const element of block) decorations.add(element);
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
          if (allowTables)
            return renderReportText(
              text,
              p.variant === "caption" ? "notation" : "normal",
              () => tables < 5 && ++tables,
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
          if (!imageKey(key)) throw Error("invalid_image_key");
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
    const card = {
      schema: "2.0",
      config: {
        wide_screen_mode: true,
        ...(update ? { update_multi: true } : {}),
        ...(isForm || used.has("Gallery") ? { enable_forward: false } : {}),
      },
      header: { template: tones[tone][0], title: { tag: "plain_text", content: view.title } },
      body: { elements: await render(getValue(resolver.rootNode)) },
    };
    // Keep the full paginated details and destination when a chart would exceed the Feishu patch budget.
    if (decorations.size && Buffer.byteLength(JSON.stringify(card)) > 30000)
      card.body.elements = card.body.elements.filter((e) => !decorations.has(e));
    return card;
  } finally {
    resolver?.dispose();
    processor.dispose();
  }
}
