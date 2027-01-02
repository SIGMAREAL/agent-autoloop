import { creationDrafts } from "./creation-actions.mjs";
import { Catalog, DynamicValueSchema } from "@a2ui/web_core/v1_0";
import { z } from "zod";
import { componentLibraryUrl, templateFor, cardModules, cardCatalogId, moduleDefinitions } from "./design.mjs";
import { MessageProcessor, NodeResolver, getValue, ResolvedBinding } from "@a2ui/web_core";
import { basicCatalog } from "@a2ui/web_core/catalogs/basic/v1";
const extended = new Catalog(
  cardCatalogId,
  "1.0",
  [...basicCatalog.components.values(), ...moduleDefinitions(Object.values(cardModules).flat(), z, DynamicValueSchema)],
  [...basicCatalog.functions.values()],
);
const supported = new Set(["Column", "Row", "Text", "Divider", "Button", "Image", "Modal"]);

export function navigation(url) {
  if (url === componentLibraryUrl) return url;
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
export async function resolveCard(view, form, visit) {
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
    return await visit({ root: getValue(resolver.rootNode), surface, modules, isForm, used });
  } finally {
    resolver?.dispose();
    processor.dispose();
  }
}

export const value = (v) => (v instanceof ResolvedBinding ? v.value : v);
export function destinationOf(node, definition, surfaceId) {
  const url = node.context.dataContext.resolveDynamicValue(definition.action.functionCall.args.url);
  if (surfaceId === "operations" && Object.values(creationDrafts).includes(url)) return url;
  if (
    surfaceId === "operations" &&
    typeof url === "string" &&
    /^https:\/\/admin\.petwins\.site\/admin\/(?:invitations|users\/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}|pet-creations\/[a-zA-Z0-9_-](?:[a-zA-Z0-9_-]|%3A){0,196})$/.test(
      url,
    )
  )
    return url;
  return navigation(url);
}

export { getValue };
