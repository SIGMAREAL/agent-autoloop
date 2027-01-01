// Persisted surface ids are shared by delivered cards, live views and saved links.
import assert from "node:assert/strict";
import { templates, components, templateFor, cardModules } from "../packages/a2ui/design.mjs";
const families = {
  Message: ["reply"],
  Entity: ["github", "pr_list"],
  Report: ["operations"],
  Resource: ["assets", "sheet"],
  Form: ["feedback", "controls"],
};
assert.equal(templates.length, Object.keys(families).length);
for (const [name, ids] of Object.entries(families)) {
  const family = templateFor(ids[0]);
  assert.equal(family.name, name);
  assert.deepEqual(family.ids, ids);
  assert.ok(family.label && family.preview.length);
}
for (const id of Object.keys(cardModules)) templateFor(id);
const keys = Object.keys(components);
assert.deepEqual(new Set(templates.flatMap((t) => t.preview)), new Set(keys));
assert.deepEqual(
  new Set(keys),
  new Set(["Metric", "Table", "Chart", "Funnel", "Entity", "Gallery", "Timeline", "Form", "Text"]),
);
console.log("A2UI 组件与模板检查通过", templates.length, keys.length);
