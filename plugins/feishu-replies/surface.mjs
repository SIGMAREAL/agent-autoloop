import { MessageProcessor, NodeResolver, getValue } from "@a2ui/web_core";
import { basicCatalog } from "@a2ui/web_core/catalogs/basic/v1";
const supported = new Set(["Column", "Row", "Text", "Divider", "Button", "Image"]);
export function navigation(url) {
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

// Both platform adapters share official Core validation and data binding.
export async function withSurface(view, visit) {
  const message = view?.messages?.[0],
    surface = message?.createSurface;
  if (
    typeof view?.title !== "string" ||
    view.title.length > 200 ||
    view.messages.length !== 1 ||
    message.version !== "1.0" ||
    !surface ||
    surface.catalogId !== basicCatalog.id ||
    !Array.isArray(surface.components) ||
    surface.components.length > 500
  )
    throw new Error("unsupported_a2ui_surface");
  for (const c of surface.components) {
    if (!supported.has(c.component)) throw new Error("unsupported_a2ui_component");
    if (c.component === "Text" && !literalOrPath(c.text)) throw new Error("unsupported_a2ui_binding");
    if (c.component === "Image" && (c.variant !== "avatar" || !literalOrPath(c.url)))
      throw new Error("unsupported_a2ui_image");
    if (c.component === "Button") {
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
  const processor = new MessageProcessor([basicCatalog], undefined, { version: "v1.0" });
  let resolver;
  try {
    await processor.processMessages(view.messages);
    resolver = new NodeResolver(processor.model.getSurface(surface.surfaceId));
    return await visit(getValue(resolver.rootNode), new Map(surface.components.map((c) => [c.id, c])));
  } finally {
    resolver?.dispose();
    processor.dispose();
  }
}
