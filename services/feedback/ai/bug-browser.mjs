// Executed only inside the offline reproduction sandbox. No user profile or pre-existing browser.
import { createRequire } from "node:module";
import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";

const require = createRequire(resolve("package.json"));
const { chromium } = require("playwright");
const { buildSync } = require("esbuild");
const { entry, width, height } = JSON.parse(readFileSync(0, "utf8"));
const viewport = { width, height };
const bundle = buildSync({
  stdin: { contents: entry, resolveDir: process.cwd(), loader: "tsx" },
  bundle: true,
  platform: "browser",
  format: "esm",
  write: false,
  outdir: "out",
  jsx: "automatic",
  loader: {
    ".png": "dataurl",
    ".webp": "dataurl",
    ".svg": "dataurl",
    ".woff2": "dataurl",
    ".jpg": "dataurl",
    ".gif": "dataurl",
  },
  define: { "import.meta.env.DEV": "true", "import.meta.env.PROD": "false", "import.meta.env.BASE_URL": '"/"' },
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
  await page.route("**/*", (route) =>
    route.request().url() === "https://fixture.invalid/"
      ? route.fulfill({ contentType: "text/html", body: html })
      : route.abort(),
  );
  await page.goto("https://fixture.invalid/");
  for (const file of bundle.outputFiles.filter((x) => x.path.endsWith(".css")))
    await page.addStyleTag({ content: file.text });
  const code = bundle.outputFiles.find((x) => x.path.endsWith(".js")).text;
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
