export const MAX_IMAGE = 10 * 1024 * 1024;
export function checkedImage(bytes) {
  if (bytes.length > MAX_IMAGE || bytes.length < 4) throw Error("invalid_document_image");
  const mimeType = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    ? "image/png"
    : bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
      ? "image/jpeg"
      : /^GIF8[79]a$/.test(bytes.subarray(0, 6).toString())
        ? "image/gif"
        : bytes.subarray(0, 4).toString() === "RIFF" && bytes.subarray(8, 12).toString() === "WEBP"
          ? "image/webp"
          : null;
  if (!mimeType) throw new Error("invalid_document_image");
  return { bytes, mimeType };
}
