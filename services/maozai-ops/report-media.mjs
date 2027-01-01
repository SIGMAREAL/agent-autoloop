// Only the bridge can bind an authenticated view to an evidence collection.
const mime = ["image/png", "image/jpeg", "image/webp", "video/webm", "video/mp4"];
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const sha = /^[a-f0-9]{64}$/;
const reject = (status) => new Response(null, { status, headers: { "Cache-Control": "no-store" } });
const key = (id, digest) => "reports/" + id + "/" + digest;
export async function upload(req, env) {
  const [, route, id, digest] = new URL(req.url).pathname.split("/");
  if (!env.REPORT_UPLOAD || req.headers.get("authorization") !== "Bearer " + env.REPORT_UPLOAD) return reject(403);
  if (route !== "archive" || !uuid.test(id) || !sha.test(digest)) return reject(400);
  const size = Number(req.headers.get("content-length")),
    type = req.headers.get("content-type"),
    label = req.headers.get("x-evidence-label");
  if (!/^(original|test|failed)(-\d{1,4})?$/.test(label) || !mime.includes(type) || !size || size > 64 * 1024 * 1024)
    return reject(400);
  const k = key(id, digest),
    bucket = env.REPORTS;
  await bucket.put(k, req.body, {
    sha256: digest,
    httpMetadata: { contentType: type },
    customMetadata: { label },
    onlyIf: { etagDoesNotMatch: "*" },
  });
  const head = await bucket.head(k);
  if (
    !head ||
    head.size !== size ||
    head.checksums.toJSON().sha256 !== digest ||
    head.httpMetadata.contentType !== type
  )
    return reject(409);
  return Response.json({ digest, size, id }, { headers: { "Cache-Control": "no-store" } });
}
export async function listMedia(bucket, id, view) {
  if (!bucket || !uuid.test(id)) return [];
  const files = await bucket.list({ prefix: key(id, ""), include: ["customMetadata", "httpMetadata"], limit: 128 });
  return files.objects
    .flatMap((o) => {
      const digest = o.key.split("/").pop(),
        label = o.customMetadata?.label,
        type = o.httpMetadata?.contentType;
      if (!label || !sha.test(digest) || !mime.includes(type)) return [];
      return [{ src: "/media/" + view + "/" + digest, label, type, bytes: o.size }];
    })
    .sort(
      (a, b) =>
        Number(b.label.startsWith("original")) - Number(a.label.startsWith("original")) ||
        a.label.localeCompare(b.label, "en", { numeric: true }) ||
        a.type.localeCompare(b.type),
    );
}
export async function mediaResponse(req, bucket, id, digest) {
  if (!bucket || !uuid.test(id) || !sha.test(digest)) return reject(404);
  const range = req.headers.get("range");
  if (range && !/^bytes=(?:\d+-\d*|-\d+)$/.test(range)) return reject(416);
  const obj = await bucket.get(key(id, digest), range ? { range: req.headers } : undefined);
  if (!obj || !mime.includes(obj.httpMetadata.contentType)) return reject(404);
  const headers = new Headers({
    "Content-Type": obj.httpMetadata.contentType,
    "Cache-Control": "private, no-store",
    "Accept-Ranges": "bytes",
    "X-Content-Type-Options": "nosniff",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Content-Security-Policy": "default-src 'none'; sandbox",
  });
  let length = obj.size;
  if (range) {
    const part = obj.range;
    if (!part) return reject(416);
    length = part.length ?? Math.min(obj.size, part.suffix ?? obj.size - part.offset);
    const first = part.offset ?? obj.size - length;
    headers.set("Content-Range", "bytes " + first + "-" + (first + length - 1) + "/" + obj.size);
  }
  headers.set("Content-Length", String(length));
  return new Response(obj.body, { status: range ? 206 : 200, headers });
}
