// Keep webhook text out of durable storage. Only IDs can wake a local, read-only scope match.
const positive = (n) => Number.isSafeInteger(n) && n > 0;
const sha = (v) => (/^[a-f0-9]{40}$/.test(v ?? "") ? v : undefined);
function references(text) {
  if (typeof text !== "string") return [];
  return [...text.matchAll(/#(\d+)\b/g)].map((m) => Number(m[1])).filter(positive);
}
export function change(body, kind, base) {
  const pr = body.pull_request;
  if (kind === "issues" || kind === "issue_comment") {
    const n = body.issue?.number;
    if (positive(n)) return body.issue.pull_request ? { pr: n } : { issues: [n] };
  }
  if ((kind === "pull_request" || kind === "pull_request_review") && positive(pr?.number)) {
    const branch = Number(/^bug-feedback\/(\d+)$/.exec(pr.head?.ref)?.[1]);
    const issues = [...new Set([branch, ...references(pr.body), ...references(pr.title)].filter(positive))];
    return { pr: pr.number, issues: issues.slice(0, 64) };
  }
  if (kind === "push" && body.ref === "refs/heads/" + base && Array.isArray(body.commits)) {
    const refs = body.commits.flatMap((c) =>
      /^fix(?:\(|:|!)/i.test(c?.message) ? references(c.message.split("\n")[0]) : [],
    );
    if (refs.length) return { issues: [...new Set(refs)].slice(0, 64) };
  }
  if (kind === "status" || (["check_suite", "check_run"].includes(kind) && body.action === "completed")) {
    const head = sha(kind === "status" ? body.sha : body[kind]?.head_sha);
    if (head) return { sha: head };
  }
}
