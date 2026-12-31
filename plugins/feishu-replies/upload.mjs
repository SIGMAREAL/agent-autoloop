import { run } from "./cli.mjs";
export const imageKey = (key) => typeof key === "string" && /^img_[\w-]+$/.test(key);
export async function uploadImage({ command, profile, signal }, bytes) {
  const stdout = await run(
    command,
    [
      "im",
      "images",
      "create",
      "--profile",
      profile,
      "--as",
      "bot",
      "--data",
      '{"image_type":"message"}',
      "--file",
      "image=-",
      "--json",
    ],
    bytes,
    signal,
    20_000,
  );
  const result = JSON.parse(stdout),
    key = result.data?.image_key;
  if (result.ok !== true || result.identity !== "bot" || !imageKey(key)) throw Error("image_upload_unconfirmed");
  return key;
}
