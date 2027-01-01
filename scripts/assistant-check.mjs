// Independent, networkless test process. Populate only a trusted main archive and approved regular files.
import { execFileSync } from "node:child_process";
import {
  readFileSync,
  readdirSync,
  mkdtempSync,
  rmSync,
  mkdirSync,
  writeFileSync,
  realpathSync,
  symlinkSync,
} from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { allowedChange } from "../services/feedback/ai/auto-release.mjs";
const [bare, base, head] = process.argv.slice(2);
const root = realpathSync(join(import.meta.dirname, ".."));
const dir = realpathSync(mkdtempSync(join(tmpdir(), "assistant-test-")));
const git = (...args) =>
  execFileSync("git", ["--git-dir", bare, "-c", "core.hooksPath=/dev/null", ...args], { maxBuffer: 64000000 });
try {
  execFileSync("/usr/bin/tar", ["-xf", "-", "-C", dir], { input: git("archive", "--format=tar", base) });
  const paths = git("diff", "--no-renames", "--name-only", "-z", base, head).toString().split("\0").filter(Boolean);
  for (const path of paths) {
    if (!allowedChange(path) || !git("ls-tree", head, "--", path).toString().startsWith("100644 blob "))
      throw Error("protected_release_path");
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), git("cat-file", "blob", head + ":" + path));
  }
  const deps = [
    "",
    "packages/a2ui",
    "platforms/feishu",
    "platforms/feishu/receiver",
    "platforms/slack",
    "services/feedback/ai",
    "services/maozai-ops",
    "services/notifications",
  ];
  const sources = [];
  for (const sub of deps) {
    const modules = realpathSync(join(root, sub, "node_modules"));
    sources.push(modules);
    symlinkSync(modules, join(dir, sub, "node_modules"));
  }
  if (paths.some((p) => p.startsWith("web/"))) {
    const web = realpathSync(join(root, "web/node_modules"));
    sources.push(web, join(root, "web/package.json"));
    const local = join(dir, "web/node_modules");
    mkdirSync(join(local, "@maozai"), { recursive: true });
    for (const n of readdirSync(web)) if (n !== "@maozai") symlinkSync(join(web, n), join(local, n));
    for (const p of readdirSync(join(web, "@maozai"))) {
      const sub = realpathSync(join(web, "@maozai", p)).slice(root.length + 1);
      symlinkSync(join(dir, sub), join(local, "@maozai", p));
    }
  }
  const env = {
    PATH: "/opt/homebrew/bin:/usr/bin:/bin",
    TMPDIR: dir,
    HOME: dir,
    LANG: "en_US.UTF-8",
    OPENSSL_CONF: "/dev/null",
    CI: "1",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
  };
  const read = [
    "/System/Library",
    "/usr",
    "/bin",
    "/sbin",
    "/Library/Developer",
    "/Applications/Xcode.app",
    "/opt/homebrew/etc/openssl@3/openssl.cnf",
    "/opt/homebrew/Cellar",
    "/opt/homebrew/opt",
    "/opt/homebrew/bin",
    "/private/etc",
    "/private/var/db/timezone",
    "/dev",
    dir,
    ...sources,
  ];
  const profile =
    '(version 1)(deny default)(import "dyld-support.sb")(allow process-fork process-exec sysctl-read)(allow file-read-metadata)(allow file-read-data (literal ' +
    JSON.stringify(join(root, "web")) +
    "))(allow file-read* file-map-executable " +
    read.map((p) => "(subpath " + JSON.stringify(p) + ")").join(" ") +
    ")(allow file-write* (subpath " +
    JSON.stringify(dir) +
    ')(literal "/dev/null"))';
  const test = (...args) =>
    execFileSync("/usr/bin/sandbox-exec", ["-p", profile, process.execPath, ...args], {
      cwd: args[0] === "build.mjs" ? join(dir, "web") : dir,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 4000000,
      timeout: 180000,
    });
  test("scripts/lint-access.mjs");
  test("scripts/lint-services.ts");
  const ai = "services/feedback/ai/test/";
  test(
    "--test",
    "--test-concurrency=2",
    ...[
      ...new Set([
        ...["workspace", "context-work", "auto-release", "business", "development", "invitation-stats"].map(
          (n) => ai + n + ".test.mjs",
        ),
        ...readdirSync(join(dir, ai))
          .filter(
            (file) =>
              file.endsWith(".test.mjs") &&
              paths.some(
                (p) =>
                  p.endsWith(".mjs") && readFileSync(join(dir, ai, file), "utf8").includes("../" + p.split("/").pop()),
              ),
          )
          .map((file) => ai + file),
        "services/maozai-ops/test/controls.test.mjs",
        ...paths.filter((s) => s.endsWith(".test.mjs")),
      ]),
    ],
  );
  if (paths.some((p) => p.startsWith("web/"))) {
    test("build.mjs");
    test("--test", "web/test/*.test.mjs");
  }
  console.log("passed");
} catch (err) {
  const message = String(err.stdout || "")
    .split("\n")
    .filter((s) => /✖|not ok|Error:/.test(s))
    .slice(0, 6)
    .join("\n");
  console.error(err.message.slice(0, 160), err.status, err.signal);
  console.error(message.slice(0, 700), String(err.stderr || "").slice(0, 600));
  process.exitCode = 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
