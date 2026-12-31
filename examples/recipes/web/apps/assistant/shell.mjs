import { brandIcon } from "../../packages/ui/brand.mjs";

export function shell(share) {
  const bundle = share ? "gallery" : "app";
  const title = share ? "猫在素材库 · " + share.count + " 项" : "猫在助手";
  return `<!doctype html><html lang="zh-CN" data-mode="light"><head>
  <meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title}</title>
  <link rel="icon" href="${brandIcon}" type="image/svg+xml">
  <link rel="stylesheet" href="/${bundle}.css"><script type="module" src="/${bundle}.js"></script>
  </head><body><div id="${share ? "root" : "app"}">${share?.fallback ?? ""}</div></body></html>`;
}
