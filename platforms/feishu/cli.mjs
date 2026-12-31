import { execFile } from "node:child_process";

export function run(command, args, content, signal, timeout = 60_000) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      command[0],
      [...command.slice(1), ...args],
      { encoding: "utf8", timeout, maxBuffer: 1024 * 1024, windowsHide: true, signal },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
    child.stdin.on("error", () => {});
    child.stdin.end(content);
  });
}

export function sendArgs(profile, target, key) {
  return [
    "im",
    "+messages-send",
    "--profile",
    profile,
    "--as",
    "bot",
    ...target,
    "--msg-type",
    "interactive",
    "--content",
    "-",
    "--idempotency-key",
    key,
    "--json",
  ];
}
export function receipt(answer) {
  const id = answer?.data?.message_id;
  return answer?.ok === true && answer.identity === "bot" && typeof id === "string" && /^om_[\w-]+$/.test(id)
    ? id
    : null;
}
export async function deliver({ command, profile, target, content, signal, timeout, key, ref, execute = run }) {
  if (ref) {
    if (!/^om_[\w-]+$/.test(ref)) throw Error("reply_message_ref_required");
    const args = [
      "im",
      "messages",
      "patch",
      "--profile",
      profile,
      "--as",
      "bot",
      "--message-id",
      ref,
      "--data",
      "-",
      "--json",
    ];
    const ack = JSON.parse(await execute(command, args, JSON.stringify({ content }), signal, timeout));
    if (ack.ok !== true || ack.identity !== "bot") throw Error("reply_update_unconfirmed");
    return ref;
  }
  const id = receipt(JSON.parse(await execute(command, sendArgs(profile, target, key), content, signal, timeout)));
  if (!id) throw Error("reply_send_unconfirmed");
  return id;
}
