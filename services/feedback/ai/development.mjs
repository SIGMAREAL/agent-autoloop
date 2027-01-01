// Use an isolated Git index, never a writable copy of the service or a command supplied by the chat.
import { stripTypeScriptTypes } from "node:module";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, existsSync, writeFileSync, renameSync, rmSync, mkdtempSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { hash, requireRight } from "../../../platforms/core/rbac.mjs";

import { proposal, recent } from "./work-orders.mjs";
const actions = ["start", "list", "read", "write", "check", "propose", "recent"];
const cap = 128 * 1024;
function git(cwd, args, input) {
  return execFileSync("git", ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "--no-pager", ...args], {
    cwd,
    input,
    stdio: ["pipe", "pipe", "pipe"],
    encoding: "utf8",
    timeout: 30000,
    maxBuffer: 2 ** 22,
    env: {
      PATH: process.env.PATH,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_TERMINAL_PROMPT: "0",
      GIT_LITERAL_PATHSPECS: "1",
    },
  });
}
export function develop(c, events, args) {
  if (!c.access?.direct || events.length !== 1 || !c.development) throw Error("single_private_request_required");
  const { actor, id } = events[0];
  const owner = requireRight(c.access.file, actor, "develop");
  if (owner.role !== "superadmin") throw Error("access_denied");
  const { source, drafts, revision } = c.development;
  if (!isAbsolute(source) || !isAbsolute(drafts) || !/^[0-9a-f]{40}$/.test(revision))
    throw Error("invalid_development_config");
  const { action, path, text, sha } = args;
  if (!actions.includes(action)) throw Error("unknown_action");
  if (action === "recent") return recent(c, actor);
  const draft =
    action === "start" ? hash(JSON.stringify([owner.id, actor.route, id, revision])).slice(0, 24) : args.draft;
  if (!/^[a-f0-9]{24}$/.test(draft ?? "")) throw Error("invalid_draft");
  const root = join(drafts, hash(owner.id + ":" + actor.route)),
    dir = join(root, draft);
  if (action === "start" && !existsSync(dir)) {
    mkdirSync(root, { recursive: true, mode: 0o700 });
    const tmp = mkdtempSync(join(root, ".prepare-"));
    try {
      git(tmp, ["clone", "--no-local", "--no-checkout", "--quiet", "--", source, "."]);
      git(tmp, ["remote", "remove", "origin"]);
      git(tmp, ["read-tree", revision]);
      renameSync(tmp, dir);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
  if (!existsSync(dir)) throw Error("draft_not_found");
  if (action === "start") return { draft, revision, repository: "agent-autoloop" };
  if (action === "list") {
    const paths = git(dir, ["ls-files", "-z"])
      .split("\0")
      .filter((p) => p && p.startsWith(path ?? ""));
    return { paths: paths.slice(0, 250), total: paths.length };
  }
  if (action === "check" || action === "propose") {
    const tree = git(dir, ["write-tree"]).trim();
    const diff = git(dir, ["diff", "--no-ext-diff", "--no-textconv", "--binary", revision, tree]);
    const files = git(dir, ["diff", "--name-only", "-z", revision, tree]).split("\0").filter(Boolean);
    git(dir, ["diff", "--check", revision, tree]);
    for (const file of files) {
      const ext = file.split(".").pop();
      const code = git(dir, ["show", tree + ":" + file]);
      if (ext === "json") JSON.parse(code);
      if (["mjs", "js", "cjs", "ts"].includes(ext)) {
        const mode = ext === "cjs" ? "commonjs" : "module";
        let input = code;
        if (ext === "ts") {
          try {
            input = stripTypeScriptTypes(code);
          } catch {
            return { ok: false, file, diagnostic: "invalid_typescript" };
          }
        }
        const check = spawnSync(process.execPath, ["--check", "--input-type=" + mode], {
          input,
          encoding: "utf8",
          timeout: 5000,
          env: {},
        });
        if (check.status !== 0) return { ok: false, file, diagnostic: check.stderr?.slice(0, 1500) };
      }
    }
    if (action === "propose") {
      const { title, plan, tests } = args;
      if (
        !title ||
        !plan ||
        !tests ||
        files.some((file) => !file.startsWith("services/feedback/ai/") && !file.startsWith("web/packages/templates/"))
      )
        throw Error("unsupported_proposal");
      const changes = files.map((path) => ({
        path,
        type: "blob",
        mode: git(dir, ["ls-tree", tree, "--", path]).split(" ")[0],
        content: git(dir, ["show", tree + ":" + path]),
      }));
      return proposal(c, actor, {
        draft,
        title,
        plan,
        tests,
        tree,
        changes,
        diff,
        baseTree: git(dir, ["rev-parse", revision + "^{tree}"]).trim(),
      });
    }
    const patch = join(root, draft + ".patch");
    writeFileSync(patch, diff, { mode: 0o600 });
    return {
      ok: true,
      files,
      revision,
      patch: draft + ".patch",
      diff: diff.slice(0, 16000),
      truncated: diff.length > 16000,
    };
  }
  if (!path || path.length > 320 || !path.split("/").every((p) => /^[a-zA-Z0-9_@][a-zA-Z0-9_@.()\[\]-]*$/.test(p)))
    throw Error("invalid_path");
  const entry = git(dir, ["ls-files", "--stage", "--", path]).trim();
  const [, mode, original, exact] = entry.match(/^(100644|100755) ([0-9a-f]{40}) 0\t([^\n]+)$/) ?? [];
  if (entry && exact !== path) throw Error("invalid_path");
  const content = original ? git(dir, ["show", original]) : "";
  if (content.includes("\0") || Buffer.byteLength(content) > cap) throw Error("unsupported_file");
  if (action === "read") return { path, sha: original ?? "new", content };
  if (typeof text !== "string" || text.includes("\0") || Buffer.byteLength(text) > cap) throw Error("invalid_text");
  if (original && content === text) return { unchanged: true, sha: original };
  if ((original ?? "new") !== sha) throw Error("draft_conflict");
  const blob = git(dir, ["hash-object", "-w", "--stdin"], text).trim();
  git(dir, ["update-index", "--add", "--cacheinfo", mode ?? "100644", blob, path]);
  return { draft, path, sha: blob };
}
export function developmentTool(register, z, c) {
  if (!c.access?.direct || !c.development) return;
  register(
    "develop_assistant",
    "Only for the superadmin's explicit private request to develop this assistant. Start a draft, list by path prefix, read and write full files with their current sha (new for a new file), then check the patch. Use recent to resume. For a requested implementation call propose with a public-safe title, plan and tests to offer a private review page. Only the owner can approve the displayed scope there. When automatic delivery is enabled this covers testing, review, merge, deployment and rollback. Use recent to verify progress. Never include private data. Do not claim deployment.",
    {
      action: z.enum(actions),
      title: z.string().trim().min(1).max(80).optional(),
      plan: z.string().trim().min(1).max(4000).optional(),
      tests: z.string().trim().min(1).max(3000).optional(),
      draft: z
        .string()
        .regex(/^[0-9a-f]{24}$/)
        .optional(),
      path: z.string().max(320).optional(),
      sha: z.string().optional(),
      text: z.string().max(cap).optional(),
    },
    (args, extra, events) => ({ content: [{ type: "text", text: JSON.stringify(develop(c, events, args)) }] }),
    false,
    false,
  );
}
