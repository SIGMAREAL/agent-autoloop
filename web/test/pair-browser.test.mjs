// A stale client catalog must not leave the browser owner copying a code to the wrong chat.
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";

test("the pairing page offers a private recovery path even before a code is available", async () => {
  const { outputFiles } = buildSync({
    stdin: {
      contents: `import { PairBrowser } from "./pair-browser.jsx";
        import { renderToStaticMarkup } from "react-dom/server.edge";
        export default renderToStaticMarkup(<PairBrowser />);`,
      resolveDir: fileURLToPath(new URL("../apps/assistant/", import.meta.url)),
      loader: "jsx",
    },
    jsx: "automatic",
    platform: "browser",
    format: "esm",
    bundle: true,
    write: false,
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const { default: html } = await import(
    "data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64")
  );
  assert.match(html, /pair_browser/);
  assert.match(html, /刷新工具/);
  assert.match(html, /原对话/);
  assert.match(html, /href="https:\/\/chatgpt.com\/plugins"[^>]+noreferrer/);
});
