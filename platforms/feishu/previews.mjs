import { execFile } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { shareUrl } from "@agent-autoloop/a2ui/media-types";
import { uploadImage } from "./upload.mjs";

const convert = promisify(execFile);
const limit = 100_000_000;

// Some MP4s place their index at the end. Give the decoder a seekable, private file, never a network URL.
async function thumbnail(response, video, ffmpeg, signal) {
  const dir = await mkdtemp(join(tmpdir(), "maozai-preview-"));
  try {
    const file = join(dir, "input");
    await pipeline(
      response.body,
      async function* (stream) {
        let length = 0;
        for await (const chunk of stream) {
          length += chunk.length;
          if (length > limit) throw Error("preview_limit");
          yield chunk;
        }
      },
      createWriteStream(file, { flags: "wx", mode: 0o600 }),
      { signal },
    );
    const { stdout, stderr } = await convert(
      ffmpeg,
      [
        "-nostdin",
        "-hide_banner",
        "-protocol_whitelist",
        "file",
        "-format_whitelist",
        "png_pipe,jpeg_pipe,webp_pipe,gif,mov,mp4,m4a,3gp,3g2,mj2,matroska,webm",
        "-threads",
        "1",
        "-max_pixels",
        "48000000",
        "-i",
        file,
        "-map",
        "0:v:0",
        "-frames:v",
        "1",
        "-an",
        "-sn",
        "-vf",
        "scale=w='min(896,iw)':h='min(896,ih)':force_original_aspect_ratio=decrease",
        "-threads",
        "1",
        "-c:v",
        "png",
        "-f",
        "image2pipe",
        "pipe:1",
      ],
      { signal, timeout: 10000, maxBuffer: 4 * 1024 * 1024, encoding: "buffer", windowsHide: true },
    );
    if (!stdout.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) throw Error("invalid_thumbnail");
    const match = video && /Duration: (\d+):(\d+):(\d+\.\d+)/.exec(stderr.toString());
    const duration = match ? Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) : undefined;
    return { bytes: stdout, duration };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export function assetResolver({
  command,
  profile,
  signal,
  ffmpeg = "ffmpeg",
  fetch = globalThis.fetch,
  upload = uploadImage,
  log = () => {},
}) {
  let deadline;
  return async ({ url, index, kind }) => {
    if (
      !shareUrl.test(url) ||
      !Number.isInteger(index) ||
      index < 0 ||
      index > 4999 ||
      !["image", "video"].includes(kind)
    )
      throw Error("invalid_preview_source");
    deadline ??= AbortSignal.timeout(30000);
    const stop = signal ? AbortSignal.any([signal, deadline]) : deadline;
    stop.throwIfAborted();
    try {
      const video = kind === "video";
      const r = await fetch(url + "/" + index + "?preview=" + (video ? "1" : "thumb"), {
        redirect: "error",
        signal: stop,
      });
      if (!r.ok || !r.body || !r.headers.get("content-type")?.startsWith(kind + "/")) {
        await r.body?.cancel();
        throw Error("invalid_preview");
      }
      if (Number(r.headers.get("content-length")) > limit) {
        await r.body.cancel();
        throw Error("preview_limit");
      }
      const { bytes, duration } = await thumbnail(r, video, ffmpeg, stop);
      const key = await upload({ command, profile, signal: stop }, bytes);
      return { key, duration };
    } catch (e) {
      log("resource preview unavailable for item " + index);
      throw e;
    }
  };
}
