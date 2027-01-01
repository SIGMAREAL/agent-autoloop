import { build } from "esbuild";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { relative, resolve, join } from "node:path";
import { shell } from "./apps/assistant/shell.mjs";

// Both hosts serve the same entry and lazy chunks. Keep their original filenames and isolated static roots.
process.chdir(import.meta.dirname);
const ops = "../services/maozai-ops/dist";
const assets = "../services/maozai-assets/dist";
const bundle = await build({
  entryPoints: ["apps/assistant/main.jsx"],
  format: "esm",
  target: "es2022",
  jsx: "automatic",
  splitting: true,
  chunkNames: "chunks/[name]-[hash]",
  bundle: true,
  minify: true,
  alias: { "@a2ui/web_core": "@a2ui/web_core", zod: "zod" },
  define: { "process.env.NODE_ENV": '"production"' },
  legalComments: "inline",
  outdir: "dist",
  write: false,
});
const styles = (...files) => files.map((file) => readFileSync(file, "utf8")).join("\n");
const base = styles(
  "node_modules/@cloudflare/kumo/dist/styles/kumo-standalone.css",
  "packages/ui/design.css",
  "packages/templates/components/gallery.css",
);
function publish(dir, entry, css) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir + "/chunks", { recursive: true });
  for (const file of bundle.outputFiles) {
    const name = relative(resolve("dist"), file.path);
    writeFileSync(join(dir, name === "main.js" ? entry + ".js" : name), file.contents);
  }
  writeFileSync(dir + "/" + entry + ".css", base + "\n" + css);
}
publish(ops, "app", styles("packages/templates/layout.css", "packages/templates/reports/journey.css"));
writeFileSync(ops + "/index.html", shell());
publish(assets, "gallery", styles("packages/templates/assets/styles.css"));
const skill = "../services/maozai-assets/skill/maozai-assets";
for (const file of [".assetsignore", "SKILL.md", "scripts/cli.mjs", "agents/openai.yaml"])
  cpSync(skill + "/" + file, assets + "/" + file);
