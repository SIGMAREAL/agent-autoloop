import { parse } from "@babel/parser";
import { posix } from "node:path";
import { isBuiltin } from "node:module";

const componentFiles = new Map([
  ["MetricStrip", "components/metric.jsx"],
  ["DataGrid", "components/table.jsx"],
  ["FilterTable", "components/table.jsx"],
  ["Series", "components/chart.jsx"],
  ["Comparison", "components/blocks.jsx"],
  ["Entity", "components/blocks.jsx"],
  ["Timeline", "components/blocks.jsx"],
  ["Gallery", "assets/cards.jsx"],
  ["InvitationDraft", "controls.jsx"],
  ["RichText", "messages/rich-text.jsx"],
]);
const shared =
  /^(?:@agent-autoloop\/(?:a2ui|platform-core)|@modelcontextprotocol\/sdk|@a2ui\/web_core|esbuild|zod|ws)(?:\/|$)/;
export function checkImports(path: string, source: string, errors: string[]) {
  const [layer, owner] = path.split("/");
  if (!["services", "packages", "platforms", "web", "plugins"].includes(layer)) return;
  if (layer === "web" && !/\.[cm]?[jt]sx?$/.test(path)) return;
  const fail = (s: string) => errors.push(path + "：依赖超出分层边界 " + s);
  if (layer === "services" && !path.includes("/test/")) {
    if (path !== "services/maozai-ops/report-media.mjs" && /\bREPORTS\s*\.\s*(?:put|get|list|delete)\s*\(/.test(source))
      fail("报告附件须走统一存储");
    if (
      !["services/maozai-ops/edge.mjs", "services/feedback/ai/report-archive.mjs"].includes(path) &&
      /["']\/archive\//.test(source)
    )
      fail("报告归档须校验后再清理");
  }
  function check(s: string) {
    if (isBuiltin(s)) return;
    if (["playwright", "vite", "@tailwindcss/vite"].includes(s) && path === "services/feedback/ai/bug-browser.mjs")
      return;
    if (s === "express" && ["services/feedback/ai/remote.mjs", "services/feedback/ai/package.json"].includes(path))
      return;
    if (
      s === "pg" &&
      [
        "services/notifications/package.json",
        "services/notifications/creation/main.mjs",
        "services/notifications/wecom-listener.mjs",
      ].includes(path)
    )
      return;
    if (layer === "plugins") {
      if (/^@(slack|larksuiteoapi)\//.test(s)) fail(s);
      return;
    }
    if (layer === "web") {
      if (
        /^(marked|mermaid|dompurify|highlight\.js)(?:\/|$)/.test(s) &&
        !path.startsWith("web/packages/templates/messages/")
      )
        fail("报告富文本只能在共用模板渲染");
      if (/^@cloudflare\/kumo(?:\/index)?$/.test(s)) fail("A2UI 请从 Kumo 子模块导入");
      if (
        /^@cloudflare\/kumo\/components\/table(?:[./]|$)/.test(s) &&
        path !== "web/packages/templates/components/table.jsx"
      )
        fail("A2UI 表格请用 DataGrid");
      if (
        /^(?:echarts|@cloudflare\/kumo\/components\/chart)(?:[./]|$)/.test(s) &&
        path !== "web/packages/templates/components/chart.jsx"
      )
        fail("A2UI 图表请用 Series");
      if (path === "web/packages/templates/components/library.jsx" && s.includes("api-client"))
        fail("A2UI 组件库只能使用示例数据");
      if (/^@(slack|larksuiteoapi)\//.test(s)) fail(s);
      if (s.includes("platforms/") || (s.startsWith("@agent-autoloop/") && !shared.test(s))) fail(s);
      return;
    }
    if (!s.startsWith(".")) {
      if (
        !shared.test(s) &&
        (layer !== "platforms" || owner === "core" || s.startsWith("@agent-autoloop/") || /^[#\/]|:/.test(s))
      )
        fail(s);
      return;
    }
    const [target, name] = posix
      .normalize(posix.join(posix.dirname(path), s.replaceAll("\\", "/").split(/[?#]/)[0]))
      .split("/");
    if (
      layer === "services" &&
      (target === "services" ||
        (target === "web" && name === "apps") ||
        (target === "worker" && name === "contract.ts"))
    )
      return;
    if (layer === "platforms" && target === "host" && ["channels.ts", "lines.ts", "command.ts"].includes(name)) return;
    if (
      target === "packages" ||
      (target === layer && name === owner) ||
      (target === "platforms" && name === "core" && layer !== "packages")
    )
      return;
    fail(s);
  }
  if (path.endsWith("/package.json")) {
    const pkg = JSON.parse(source);
    for (const group of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"])
      for (const [name, version] of Object.entries(pkg[group] ?? {})) {
        check(name);
        if (typeof version === "string" && version.startsWith("file:")) check(version.slice(5));
      }
    return;
  }
  if (!/\.[cm]?[jt]sx?$/.test(path)) return;
  const tree = parse(source, {
    sourceType: "unambiguous",
    plugins: ["typescript", "jsx"],
    createImportExpressions: true,
  });
  function visit(n: any): void {
    if (!n || typeof n !== "object") return;
    if (Array.isArray(n)) {
      n.forEach(visit);
      return;
    }
    if (layer === "web") {
      const tag =
        n.type === "JSXOpeningElement"
          ? n.name?.name
          : n.type === "CallExpression" &&
              ["createElement", "jsx", "jsxs"].includes(n.callee?.name ?? n.callee?.property?.name)
            ? n.arguments[0]?.value
            : undefined;
      if (["table", "thead", "tbody", "tr", "th", "td"].includes(tag)) fail("A2UI 表格请用 DataGrid");
      if (n.type === "FunctionDeclaration" || n.type === "VariableDeclarator") {
        const owner = componentFiles.get(n.id?.name);
        if (owner && path !== "web/packages/templates/" + owner) fail("A2UI 组件已在 " + owner + " 定义");
        if (
          n.init?.type === "ArrayExpression" &&
          n.init.elements.some(
            (e: any) =>
              e?.properties?.some((p: any) => p.key?.name === "ids") &&
              e.properties.some((p: any) => p.key?.name === "name"),
          )
        )
          fail("A2UI 模板只在 packages/a2ui 登记");
      }
      if (
        path === "web/packages/templates/components/library.jsx" &&
        n.type === "CallExpression" &&
        (n.callee?.name === "fetch" || n.callee?.property?.name === "fetch")
      )
        fail("A2UI 组件库不可请求业务数据");
    }
    let arg;
    if (["ImportDeclaration", "ExportAllDeclaration", "ExportNamedDeclaration"].includes(n.type)) arg = n.source;
    if (n.type === "ImportExpression") arg = n.source;
    if (
      n.type === "CallExpression" &&
      (n.callee.name === "require" ||
        n.callee.property?.name === "require" ||
        (n.callee.object?.name === "require" && n.callee.property?.name === "resolve"))
    )
      arg = n.arguments[0];
    if (n.type === "NewExpression" && n.callee.name === "URL" && n.arguments[1]?.object?.type === "MetaProperty")
      arg = n.arguments[0];
    if (layer !== "platforms" && n.type === "StringLiteral" && n.value === "+messages-send") fail("平台发送命令");
    if (layer === "services" || layer === "packages" || layer === "plugins" || layer === "web") {
      if (
        n.type === "ObjectExpression" &&
        n.properties.some((p: any) => (p.key?.name ?? p.key?.value) === "schema" && p.value?.value === "2.0") &&
        n.properties.some((p: any) => (p.key?.name ?? p.key?.value) === "body")
      )
        fail("平台卡片");

      if (
        n.type === "ObjectProperty" &&
        ["msgtype", "template_card", "open_id", "chat_id", "tenant_key", "receive_id_type", "channel_id"].includes(
          n.key.name ?? n.key.value,
        )
      )
        fail("原生消息字段");
      if (
        ["StringLiteral", "TemplateElement"].includes(n.type) &&
        /(?:\/open-apis\/|slack\.com\/api\/|qyapi\.weixin\.qq\.com\/)/i.test(n.value.cooked ?? n.value)
      )
        fail("平台接口");
    }
    if (arg) {
      if (arg.type === "StringLiteral") check(arg.value);
      else if (arg.type === "TemplateLiteral" && !arg.expressions.length) check(arg.quasis[0].value.cooked);
      else if (
        layer !== "plugins" &&
        path !== "platforms/core/policy.mjs" &&
        !(
          path === "services/feedback/ai/diagnostics/visual.mjs" &&
          source.slice(arg.start, arg.end).includes('"scripts/testing/interactions/visual-contracts.mjs"')
        )
      )
        fail("动态模块");
    }
    for (const [key, v] of Object.entries(n)) if (!["loc", "extra", "comments", "tokens"].includes(key)) visit(v);
  }
  visit(tree.program);
}
export function checkAdapters(input: ReadonlyMap<string, string>, errors: string[]) {
  const names = new Set(
    [...input.keys()].map((p) => /^platforms\/([^/]+)\//.exec(p)?.[1]).filter((n) => n && n !== "core"),
  );
  for (const id of names) {
    const base = "platforms/" + id + "/";
    const manifest = JSON.parse(input.get(base + "platform.json") || "{}");
    if (
      manifest.id !== id ||
      !Array.isArray(manifest.capabilities) ||
      !manifest.capabilities.includes("send") ||
      !input.has(base + "ports.mjs")
    )
      errors.push(base + "platform.json：平台须提供能力清单和 ports.mjs。");
  }
}
