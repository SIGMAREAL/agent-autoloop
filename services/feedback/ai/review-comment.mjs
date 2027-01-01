// Independently authored issues keep their body. A single comment owned by the reviewer accumulates evidence.
export async function comment(db, api, root, row, link, start, end, details) {
  const issue = await api("GET", root + "/" + link.issue);
  if (issue.number !== link.issue || issue.pull_request) throw Error("invalid_related_issue");
  const path = root + "/" + link.issue + "/comments";
  const me = await api("GET", "user");
  if (!Number.isSafeInteger(me?.id)) throw Error("unknown_writer");
  let message;
  if (link.comment > 0) message = await api("GET", root + "/comments/" + link.comment);
  else {
    const list = await api("GET", path, { per_page: "100" });
    if (!Array.isArray(list) || list.length === 100) throw Error("incomplete_comments");
    message = list.find((v) => v.user?.id === me.id && v.body?.includes(start));
  }
  if (!message) {
    if (link.comment === -1) throw Error("pending_comment");
    db.prepare("UPDATE review_related SET comment=-1 WHERE id=?").run(row.id);
    try {
      message = await api("POST", path, { body: details });
    } catch (e) {
      if (e.outcome === "rejected") db.prepare("UPDATE review_related SET comment=NULL WHERE id=?").run(row.id);
      throw e;
    }
  } else {
    if (message.user?.id !== me.id || !message.body?.startsWith(start) || !message.body.endsWith(end))
      throw Error("comment_changed");
    if (message.body !== details) await api("PATCH", root + "/comments/" + message.id, { body: details });
  }
  if (!Number.isSafeInteger(message.id)) throw Error("missing_comment");
  db.prepare("UPDATE review_related SET comment=? WHERE id=?").run(message.id, row.id);
  return issue;
}
