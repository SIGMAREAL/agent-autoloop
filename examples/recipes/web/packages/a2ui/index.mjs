export { mediaType, durationLabel } from "../../../../../plugins/feishu-replies/media-types.mjs";
import * as core from "@a2ui/web_core/v1_0";
import { z } from "zod";
export {
  templateFor,
  metrics,
  unit,
  reportSections,
  pageSurface,
} from "../../../../../plugins/feishu-replies/design.mjs";
export { splitText } from "../../../../../plugins/feishu-replies/tables.mjs";
import {
  gap,
  moduleDefinitions,
  templateFor,
  tones,
  catalogId,
} from "../../../../../plugins/feishu-replies/design.mjs";

export function pageResolver(origin, id) {
  const { Catalog, MessageProcessor, NodeResolver, getValue, ResolvedBinding, basicCatalog, DynamicValueSchema } = core;
  const { modules } = templateFor(id);
  const catalog = new Catalog(
    catalogId(origin, id),
    "1.0",
    [basicCatalog.components.get("Column"), ...moduleDefinitions(modules, z, DynamicValueSchema)],
    [],
  );
  return async (spec) => {
    const p = new MessageProcessor([catalog], undefined, { version: "v1.0" });
    let r;
    try {
      if (spec.createSurface?.surfaceId !== id) throw Error("Unexpected A2UI surface");
      await p.processMessages([spec]);
      r = new NodeResolver(p.model.getSurface(id));
      const root = getValue(r.rootNode);
      if (root.type !== "Column" || root.state !== "resolved") throw Error("Unexpected A2UI root");
      return Object.fromEntries(
        getValue(root.props).children.map((c) => {
          if (c.state !== "resolved" || !modules.includes(c.type)) throw Error("Unresolved component");
          const x = getValue(c.props).payload;
          const data = x instanceof ResolvedBinding ? x.value : x;
          if (!data || data["@path"]) throw Error("Missing A2UI data");
          return [c.type, data];
        }),
      );
    } finally {
      r?.dispose();
      p.dispose();
    }
  };
}
export function installDesign(id) {
  const root = document.documentElement;
  root.dataset.template = templateFor(id).name;
  root.style.setProperty("--ui-gap", gap);
  for (const [tone, [, token]] of Object.entries(tones))
    root.style.setProperty("--ui-" + tone, "var(--text-color-kumo-" + token + ")");
}
