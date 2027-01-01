// Only fixed, offline commands run inside the verification sandbox. Paths are staged files, never issue text.
import { dirname, join, basename } from "node:path";

const file =
  /^(?:[A-Za-z0-9_][\w-]*\/)*[A-Za-z0-9_][\w-]*(?:\.[\w-]+)*\.(?:[tj]sx?|[cm]js|go|py|rs|css|vue|swift|rb|java|kt|cs|html|md|svelte)$/;
const protectedPath =
  /(?:^|[/_.-])(?:auth|oauth|security|secrets?|payment|billing|permissions?|telemetry|credentials?|tokens?|deploy|release|infra|pipeline|migrations?|hooks?|governance|ci|config|scripts|workflow|rbac|policy|keys?|installer|publish|sandbox|audit)(?:$|[/_.-])/i;
function command(path, nodeBin) {
  const base = basename(path);
  if (/\.(spec|test)\.tsx?$/.test(path))
    return [
      nodeBin ? join(nodeBin, "node") : process.execPath,
      "node_modules/vitest/vitest.mjs",
      "run",
      path,
      "--maxWorkers=1",
      "--no-file-parallelism",
    ];
  if (/\.(test|spec)\.[mc]?js$/.test(path)) return [process.execPath, "--test", path];
  if (/_test\.go$/.test(path))
    return ["go", "test", "-count=1", "-mod=readonly", dirname(path) === "." ? "." : "./" + dirname(path)];
  if (/^(?:test_.*|.*_test)\.py$/.test(base))
    return ["python3", "-B", "-m", "unittest", "discover", "-s", dirname(path), "-p", base];
  if (/^tests\/[\w-]+\.rs$/.test(path)) return ["cargo", "test", "--locked", "--offline", "--test", base.slice(0, -3)];
  if (/Tests?\.swift$/.test(path))
    return ["swift", "test", "--disable-automatic-resolution", "--filter", base.slice(0, -6)];
  if (/_test\.rb$/.test(base)) return ["ruby", path];
}
export function checks(paths, nodeBin) {
  if (
    paths.length > 24 ||
    paths.some(
      (p) => !file.test(p) || protectedPath.test(p) || /(?:^|\/)(?:AGENTS|CLAUDE|README|CONTRIBUTING)\.md$/i.test(p),
    )
  )
    throw Error("unsupported_diff");
  const plans = paths.map((path) => ({ path, command: command(path, nodeBin) })).filter((x) => x.command);
  if (
    !plans.length ||
    plans.length > 4 ||
    !paths.some((p) => !command(p, nodeBin) && !/(^|\/)(tests?|__tests__)\//i.test(p))
  )
    throw Error("regression_required");
  return plans;
}
export function failedAssertion(error) {
  const log = String(error.stdout) + "\n" + String(error.stderr);
  return (
    (error.status === 1 &&
      /AssertionError|ERR_ASSERTION|expected .* to |FAIL\s+.*\s+>|--- FAIL: Test|XCTAssert|Failure:/.test(log)) ||
    (error.status === 101 && /assertion .*failed/.test(log))
  );
}
