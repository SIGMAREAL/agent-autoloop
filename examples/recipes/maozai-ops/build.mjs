import { build } from "esbuild";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
mkdirSync("dist", { recursive: true });
await build({
  entryPoints: ["web/app.jsx"],
  bundle: true,
  format: "iife",
  target: "es2022",
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"' },
  minify: true,
  legalComments: "inline",
  outfile: "dist/app.js",
});
writeFileSync(
  "dist/app.css",
  readFileSync("node_modules/@cloudflare/kumo/dist/styles/kumo-standalone.css", "utf8") +
    "\n" +
    readFileSync("../../../plugins/feishu-replies/design.css", "utf8") +
    "\n" +
    readFileSync("web/layout.css", "utf8") +
    "\n" +
    readFileSync("web/journey.css", "utf8"),
);
writeFileSync(
  "dist/index.html",
  '<!doctype html><html lang="zh-CN" data-mode="light"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>猫在运营 · 实时分析</title><link rel="stylesheet" href="/app.css"><body><div id="app"></div><script src="/app.js"></script></body></html>',
);
