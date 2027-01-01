// Executed only inside the offline reproduction sandbox. No user profile or pre-existing browser.
import { createRequire } from "node:module";
import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";

const require = createRequire(resolve("package.json"));
const { chromium } = require("playwright");
const { build } = require("vite");
const { entry, width, height } = JSON.parse(readFileSync(0, "utf8"));
const viewport = { width, height };
const styles = [
  "src/shared/product-assets/fonts.css",
  "src/ui/shared/themes/base.css",
  "src/ui/shared/themes/minimal.css",
  "src/ui/shared/themes/macintosh-1980s.css",
  "src/ui/shared/themes/atelier-retro-3d.css",
  "src/ui/index.css",
]
  .filter((file) => existsSync(file))
  .map((file) => 'import "./' + file + '";')
  .join("\n");
const tailwind = require("@tailwindcss/vite").default;
// A virtual entry keeps the checkout untouched. Vite expands import.meta.glob in application locale bundles.
const input = resolve("__repro__.tsx");
const bundle = await build({
  configFile: false,
  envFile: false,
  publicDir: false,
  cacheDir: resolve(process.env.HOME, "cache"),
  logLevel: "error",
  esbuild: { jsx: "automatic" },
  plugins: [
    tailwind(),
    {
      name: "case-entry",
      resolveId(id) {
        if (id === input) return input;
      },
      load(id) {
        if (id === input) return styles + "\n" + entry;
      },
    },
  ],
  build: {
    write: false,
    emptyOutDir: false,
    modulePreload: false,
    target: "esnext",
    minify: false,
    assetsInlineLimit: () => true,
    rollupOptions: { input, output: { inlineDynamicImports: true } },
  },
});
const html = existsSync("index.html")
  ? readFileSync("index.html", "utf8").replace(/<script\b[^>]*>[\s\S]*?<\/script>/giu, "")
  : '<!doctype html><body><div id="root"></div></body>';
const browser = await chromium.launch({ headless: true, timeout: 20000 });
try {
  const page = await browser.newPage({
    viewport,
    locale: "zh-CN",
    serviceWorkers: "block",
    recordVideo: { dir: process.env.HOME, size: viewport },
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => console.log(m.type(), m.text().slice(0, 1200)));
  await page.route("**/*", (route) => {
    const url = route.request().url();
    if (url === "https://fixture.invalid/") return route.fulfill({ contentType: "text/html", body: html });
    const font = url.match(/^https:\/\/fixture\.invalid\/fonts\/([a-zA-Z0-9_-]+\.(?:woff2?|otf|ttf))$/i)?.[1];
    if (font && existsSync("assets/product/static/fonts/" + font))
      return route.fulfill({ path: resolve("assets/product/static/fonts", font) });
    return route.abort();
  });
  await page.goto("https://fixture.invalid/");
  for (const file of bundle.output.filter((x) => x.fileName.endsWith(".css")))
    await page.addStyleTag({ content: file.source });
  const code = bundle.output.find((x) => x.type === "chunk" && x.isEntry).code;
  await page.addScriptTag({ type: "module", content: code + "\n;globalThis.__probeCompleted = true;" });
  await page
    .waitForFunction(() => globalThis.__probeCompleted, undefined, { timeout: 15000 })
    .catch((error) => {
      throw errors.length ? Error(errors.slice(0, 3).join("\n")) : error;
    });
  await page.screenshot({ path: resolve(process.env.HOME, "page.png"), timeout: 5000 });
  await page.close();
  if (errors.length) throw Error(errors.slice(0, 3).join("\n"));
} finally {
  await browser.close();
}
