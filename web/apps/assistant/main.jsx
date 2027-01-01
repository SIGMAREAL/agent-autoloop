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
  if (page.kind === "components") {
    document.title = "组件库 · 猫在助手";
    const { library } = await import("@maozai/templates/components");
    return library();
  }
  const { View } = await import("./view.jsx");
  const request = viewClient(page);
  const launch = /^#open=([a-f0-9]{64})$/.exec(location.hash)?.[1];
  if (launch) {
    history.replaceState(null, "", location.pathname);
    try {
      await request("exchange", { launch });
    } catch {
      /* A valid session can still load the same page. */
    }
  }
  return <View request={request} />;
}

if (page) {
  const root = document.getElementById(page.kind === "share" ? "root" : "app");
  if (root) {
    const content = await render(root);
    createRoot(root).render(content);
  }
}
