export function normalize(m, chat, user) {
  if (m.chat_type !== "group" || m.chat_id !== this.chat || !["text", "post"].includes(m.message_type)) return null;
  let text;
  try {
    const body = JSON.parse(m.content);
    if (m.message_type === "post") {
      const [line] = body.content;
      if (body.title || body.content.length !== 1 || !line.every((part) => part.tag === "text")) return null;
      text = line.map((part) => part.text).join("");
    } else text = body.text;
    text = text.trim().replace(/^@_user_\d+\s+/, "");
  } catch {
    return null;
  }
  return { text, id: m.message_id, user: /^ou_[\w]+$/.test(user || "") ? user : null };
}
