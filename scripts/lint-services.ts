// Run without installing any service dependencies. Test fixtures and historical plans may refer to examples.
import { checkImports, checkAdapters } from "./lint-platforms.ts";
import { readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(import.meta.dirname, "..");
const ignore = new Set(["node_modules", ".git", ".wrangler", "dist", "coverage", ".state"]);
const deployment =
  /(?:^|\/)(?:package(?:-lock)?\.json|wrangler\.(?:toml|jsonc?)|Dockerfile(?:\..*)?|\.slack\/hooks\.json|(?:docker-)?compose\.ya?ml|Procfile|[^/]+\.(?:service|plist))$/;
const production =
  /^(?:package\.json$|\.github\/workflows\/|(?:web|services|platforms|packages|plugins|kernel|host|protocol|worker|bin|cli|scripts)\/)/;
export function files(base: string, dir = "", found = new Map<string, string>()) {
  for (const item of readdirSync(join(base, dir), { withFileTypes: true })) {
    if (ignore.has(item.name)) continue;
    const path = posix.join(dir, item.name);
    if (item.isDirectory()) files(base, path, found);
    else if (item.isFile() && (production.test(path) || deployment.test(path))) {
      const source =
        (deployment.test(path) || /\.(?:[cm]?[jt]sx?|py|sh|ps1|ya?ml|toml|jsonc?)$/.test(path)) &&
        !path.endsWith("package-lock.json");
      found.set(path, source ? readFileSync(join(base, path), "utf8") : "");
    }
  }
  return found;
}

export function lint(input: ReadonlyMap<string, string> = files(root)) {
  const errors: string[] = [];
  const services = new Set<string>();
  for (const [path, source] of input) {
    if (
      deployment.test(path) &&
      !/^(?:platforms\/[^/]+\/\.slack\/hooks\.json$|services\/|(?:web|plugins|platforms|packages)\/.*\bpackage(?:-lock)?\.json$|package(?:-lock)?\.json$)/.test(
        path,
      )
    )
      errors.push(path + "：独立安装或部署的业务应放在 services/。");
    const service = /^services\/([^/]+)\//.exec(path)?.[1];
    if (service) services.add(service);
    if (path.startsWith("services/") && !service && /\.(?:[cm]?[jt]sx?|json|toml)$/.test(path))
      errors.push(path + "：服务实现应有独立子目录。");
    if (!production.test(path) || /(?:^|\/)(?:tests?|fixtures)\/|\.test\./.test(path)) continue;
    checkImports(path, source, errors);
    if (/\bexamples(?:[\\/]+|["'\x60]\s*,\s*["'\x60])recipes\b/.test(source))
      errors.push(path + "：生产代码、构建和发布入口不能依赖示例目录。");
    if (path.startsWith("services/") && path.endsWith("/package.json")) {
      const pkg = JSON.parse(source);
      if (pkg.private !== true || typeof pkg.scripts?.test !== "string" || !pkg.scripts.test.trim())
        errors.push(path + "：服务须声明 private 和 test 脚本。");
      if (!input.has(posix.join(posix.dirname(path), "package-lock.json")))
        errors.push(path + "：服务缺少独立锁文件。");
    }
  }
  for (const name of services)
    if (!input.has("services/" + name + "/package.json")) errors.push("services/" + name + "：服务缺少 package.json。");
  checkAdapters(input, errors);
  return errors;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const errors = lint();
  if (errors.length) {
    console.error(errors.join("\n"));
    process.exitCode = 1;
  } else console.log("服务目录和依赖检查通过。");
}
