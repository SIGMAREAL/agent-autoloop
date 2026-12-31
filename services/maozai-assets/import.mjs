// Import only immutable, verified Git blobs. Never check out or execute source assets.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { client } from "./cli.mjs";
const [ref, remote] = process.argv.slice(2);
if (!/^[a-f0-9]{40}$/.test(ref)) throw Error("commit_required");
const repo = "hokeem/maozai-assets";
const git = (...args) => execFileSync("git", ["--git-dir", remote, ...args], { maxBuffer: 110000000 });
const tree = remote
  ? git("ls-tree", "-r", "-z", "-l", ref)
      .toString()
      .split("\0")
      .filter(Boolean)
      .map((row) => {
        const [mode, type, sha, size] = row.replace(/\t/, " ").split(/ +/);
        return { mode, type, sha, size: Number(size), path: row.slice(row.indexOf("\t") + 1) };
      })
  : JSON.parse(execFileSync("gh", ["api", "repos/" + repo + "/git/trees/" + ref + "?recursive=1"])).tree;
const objects = tree.filter((x) => x.type === "blob" && x.mode === "100644");
const c = client();
const seen = new Map((await c.list()).map((o) => [o.path, o]));
const queue = objects.sort((a, b) => a.size - b.size);
let ok = 0,
  bad = 0;
async function upload() {
  while (queue.length) {
    const item = queue.shift();
    const { size, sha, path } = item;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        if (!remote && seen.has(path)) break;
        let data;
        if (remote) data = git("cat-file", "blob", sha);
        else {
          const r = await fetch(
            "https://raw.githubusercontent.com/" +
              repo +
              "/" +
              ref +
              "/" +
              path.split("/").map(encodeURIComponent).join("/"),
            { redirect: "error", signal: AbortSignal.timeout(120000) },
          );
          if (!r.ok) throw Error("raw_http_" + r.status);
          data = Buffer.from(await r.arrayBuffer());
        }
        if (
          data.length !== size ||
          createHash("sha1")
            .update("blob " + size + "\0")
            .update(data)
            .digest("hex") !== sha
        )
          throw Error("source_hash_mismatch");
        const digest = createHash("sha256").update(data).digest("hex");
        if (seen.get(path)?.sha256 !== digest) await c.put(path, data);
        if (++ok % 20 === 0) console.log({ ok, bad });
        break;
      } catch (e) {
        if (attempt === 3) {
          bad++;
          console.error(sha, e.message, e.cause?.code || "");
        } else await new Promise((r) => setTimeout(r, attempt * 1200));
      }
    }
  }
}
await Promise.all(Array.from({ length: remote ? 4 : 6 }, upload));
console.log({ ok, bad, total: (await c.list()).length });
if (bad) process.exitCode = 1;
