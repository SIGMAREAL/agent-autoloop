export function markdownPayload(content: string) {
  if (Buffer.byteLength(content) > 2048) throw Error("企微消息超过 2048 字节，请缩短卡片");
  return { msgtype: "markdown", markdown: { content } };
}
export async function requireZeroCode(response: Response) {
  if (!response.ok) throw Error("HTTP " + response.status);
  const result = await response.json();
  if (result.errcode !== 0)
    throw Object.assign(new Error(`发送失败：${result.errmsg ?? result.errcode}`), {
      rejected: Number.isInteger(result.errcode),
    });
}
