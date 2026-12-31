import { createRoot } from "react-dom/client";
import { route, viewClient } from "@maozai/api-client";
import { installDesign } from "@maozai/a2ui";

const page = route(location.pathname);
async function render(root) {
  if (page.kind === "share") {
    const { share } = await import("./share.jsx");
    return share(root);
  }
  installDesign("operations");
  const { View } = await import("./view.jsx");
  return <View request={viewClient(page)} />;
}

if (page) {
  const root = document.getElementById(page.kind === "share" ? "root" : "app");
  if (root) {
    const content = await render(root);
    createRoot(root).render(content);
  }
}
