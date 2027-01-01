// Only files staged under an operator-owned evidence tree are disposable.
import {
  readFileSync,
  writeFileSync,
  lstatSync,
  realpathSync,
  readdirSync,
  unlinkSync,
  existsSync,
  renameSync,
  mkdirSync,
  watch,
} from "node:fs";
import { join, resolve } from "node:path";
import { homedir } from "node:os";
import { randomUUID, createHash } from "node:crypto";
import { invokeJob } from "../../../platforms/core/rbac.mjs";
import { origin } from "../../../packages/a2ui/pages.mjs";
const keyFile = join(homedir(), ".config/autoloop-fleet/report-upload.key");
const digestOf = (data) => createHash("sha256").update(data).digest("hex");
const types = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  webm: "video/webm",
  mp4: "video/mp4",
};
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
export async function flushReport({ dir, items, id }, send) {
  if (realpathSync(dir) !== resolve(dir)) throw Error("invalid_archive_root");
  for (const { name, label } of items) {
    const type = types[name.split(".").pop()];
    if (!/^[\w@.-]+\.(png|jpe?g|webp|webm|mp4)$/.test(name) || !type) throw Error("invalid_attachment");
    const path = join(dir, name);
    if (!existsSync(path)) continue;
    const st = lstatSync(path);
    if (!st.isFile() || st.nlink !== 1 || st.size > 64 * 1024 * 1024 || !st.size) throw Error("unsafe_attachment");
    const bytes = readFileSync(path),
      digest = digestOf(bytes);
    const result = await send({ id, digest, size: bytes.length, type, label }, bytes);
    if (!result || result.id !== id || result.size !== bytes.length || result.digest !== digest)
      throw Error("unverified_upload");
    const after = lstatSync(path);
    if (!after.isFile() || st.ino !== after.ino || st.dev !== after.dev || digestOf(readFileSync(path)) !== digest)
      throw Error("attachment_changed");
    writeFileSync(path + ".receipt", JSON.stringify({ id, digest, size: bytes.length, label, type }), {
      mode: 0o600,
      flush: true,
    });
    unlinkSync(path);
  }
}
export async function uploadReport({ id, digest, type, label }, body) {
  if (!uuid.test(id) || !lstatSync(keyFile).isFile() || lstatSync(keyFile).mode & 0o077) throw Error("archive_config");
  const key = readFileSync(keyFile, "utf8").trim();
  if (!/^[a-f0-9]{64}$/.test(key)) throw Error("archive_secret");
  const res = await fetch(origin + "/archive/" + id + "/" + digest, {
    method: "PUT",
    body,
    redirect: "error",
    signal: AbortSignal.timeout(60000),
    headers: {
      "content-length": String(body.length),
      Authorization: "Bearer " + key,
      "Content-Type": type,
      "X-Evidence-Label": label,
    },
  });
  if (!res.ok) throw Error("archive_http_" + res.status);
  return res.json();
}
export function archiveRoot(c) {
  return join(c.bugGovernance.work, "evidence");
}
export function queueMedia(c, id, number, output, source = false) {
  if (!existsSync(keyFile) || !uuid.test(id)) return;
  const root = archiveRoot(c),
    name = "case-" + number + "-" + id;
  if (output !== join(root, name)) return;
  const queue = join(root, "pending");
  mkdirSync(queue, { recursive: true, mode: 0o700 });
  const items = [];
  let seq = 0;
  for (const folder of readdirSync(output)
    .filter((n) => uuid.test(n))
    .sort((a, b) => lstatSync(join(output, a)).mtimeMs - lstatSync(join(output, b)).mtimeMs)) {
    if (realpathSync(join(output, folder)) !== join(output, folder)) continue;
    const record = join(output, folder + ".json");
    if (!source && !existsSync(record)) continue;
    if (source && existsSync(record)) continue;
    const state = source ? "original" : JSON.parse(readFileSync(record, "utf8")).ok ? "test" : "failed";
    const files = readdirSync(join(output, folder)).filter((f) =>
      /^(page\.png|[\w@.-]+\.(webm|mp4)|original\.([jp]peg|png|jpg|webp))$/.test(f),
    );
    if (files.length)
      items.push({ folder, items: files.map((file) => ({ name: file, label: state + "-" + (seq + 1) })) });
    if (files.length) seq++;
  }
  if (!items.length) return;
  const path = join(queue, randomUUID());
  writeFileSync(path, JSON.stringify({ id, number, items }), { mode: 0o600, flush: true });
  renameSync(path, path + ".ready");
}
export function queueOriginal(c, id, number, files) {
  if (!existsSync(keyFile) || !uuid.test(id) || !Number.isSafeInteger(number)) return;
  const output = join(archiveRoot(c), "case-" + number + "-" + id);
  for (const { ext, bytes } of files) {
    if (!Object.hasOwn(types, ext)) throw Error("unsupported_extension");
    const dir = join(output, randomUUID());
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, "original." + ext), bytes, { mode: 0o600 });
  }
  queueMedia(c, id, number, output, true);
}
export async function drain(c) {
  const root = archiveRoot(c),
    queue = join(root, "pending");
  if (!existsSync(queue)) return;
  let failures = 0;
  for (const name of readdirSync(queue).filter((n) => n.endsWith(".ready"))) {
    try {
      const path = join(queue, name),
        { id, number, items } = JSON.parse(readFileSync(path, "utf8"));
      if (!Number.isSafeInteger(number) || !uuid.test(id)) throw Error("invalid_archive");
      for (const group of items) {
        if (!uuid.test(group.folder)) throw Error("invalid_group");
        const dir = join(root, "case-" + number + "-" + id, group.folder);
        await flushReport({ id, dir, items: group.items }, (info, bytes) =>
          invokeJob(c.authority, "cloudflare.r2.upload", { id, digest: info.digest }, () => uploadReport(info, bytes)),
        );
      }
      unlinkSync(path);
    } catch (error) {
      failures++;
      console.error(
        "archive_deferred",
        error.code || String(error.message).match(/^archive_http_\d+/)?.[0] || "unconfirmed",
      );
    }
  }
  return failures;
}
export function startArchive(config) {
  if (!existsSync(config) || !existsSync(keyFile)) return;
  const read = () => JSON.parse(readFileSync(config, "utf8"));
  const dir = join(archiveRoot(read()), "pending");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  let running = false,
    changed = false,
    timer,
    delay = 5000;
  const check = async () => {
    if (running) {
      changed = true;
      return;
    }
    running = true;
    clearTimeout(timer);
    let retry = true;
    try {
      do {
        changed = false;
        retry = await drain(read());
      } while (changed);
    } catch {
      console.error("archive_unavailable");
    } finally {
      running = false;
    }
    if (retry) {
      timer = setTimeout(check, delay);
      delay = Math.min(delay * 2, 900000);
    } else delay = 5000;
  };
  watch(dir, { persistent: false }, (_, file) => {
    if (file?.endsWith(".ready") && existsSync(join(dir, file))) void check();
  }).on("error", () => console.error("archive_watch_unavailable"));
  void check();
}
