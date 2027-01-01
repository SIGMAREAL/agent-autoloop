import { resolveCard, value, destinationOf, getValue } from "../../../packages/a2ui/resolve.mjs";
import { feedbackForm, templateFor } from "../../../packages/a2ui/design.mjs";

export function resolveDocument({ surface, title }) {
  const form = templateFor(surface.createSurface.surfaceId).name === "Form" ? feedbackForm : undefined;
  return resolveCard({ title, messages: [surface] }, form, ({ root, surface }) => {
    const definitions = new Map(surface.components.map((c) => [c.id, c]));
    function read(node) {
      if (node.state !== "resolved") throw Error("unresolved_component");
      const id = node.componentId,
        props = getValue(node.props),
        definition = definitions.get(id),
        item = { id, type: node.type };
      switch (node.type) {
        case "Column":
        case "Row":
          return { ...item, children: props.children.map(read) };
        case "Text":
          return { ...item, text: value(props.text), variant: props.variant };
        case "Modal":
          return { ...item, label: read(props.trigger).text, content: read(props.content) };
        case "Card":
          return { ...item, content: read(props.child) };
        case "Button": {
          const action = definition.action.event?.name;
          return {
            ...item,
            label: read(props.child).text,
            ...(action ? { action } : { url: destinationOf(node, definition) }),
          };
        }
        case "Image":
          return { ...item, label: value(props.description) };
        case "Divider":
          return item;
        case "ChoicePicker":
        case "TextField":
          return {
            ...item,
            label: value(props.label),
            options: props.options?.map((o) => ({ value: o.value, label: value(o.label) })),
          };
        case "Steps":
        case "DataTable":
        case "MetricStrip":
        case "Trend":
        case "Funnel":
        case "Ranking":
          return { ...item, data: value(props.payload) };
        default:
          throw Error("unsupported_component");
      }
    }
    return read(root);
  });
}
