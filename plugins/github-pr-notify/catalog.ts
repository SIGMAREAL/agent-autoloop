// The private index is a projection of the fixed list and one verified organization.
import { readFileSync, writeFileSync, renameSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import { randomUUID } from "node:crypto";

export type Catalog = { organization: string; id: number; since: string; file: string };
export type Graph = (query: string, after?: string) => Promise<any>;
export const REPO = /^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}\/[a-zA-Z0-9_.-]{1,100}$/;
const normalize = (name: string) => name.toLowerCase();
const owned = (name: string, c: Catalog) => normalize(name).startsWith(normalize(c.organization) + "/");
function index(c: Catalog): string[] {
  if (
    !/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(c.organization) ||
    !Number.isSafeInteger(c.id) ||
    c.id < 1 ||
    !Number.isFinite(Date.parse(c.since)) ||
    !isAbsolute(c.file) ||
    statSync(c.file).mode & 0o077
  )
    throw Error("需要受信任的组织和私有仓库清单");
  const names = JSON.parse(readFileSync(c.file, "utf8"));
  if (!Array.isArray(names) || names.some((n) => typeof n !== "string" || !REPO.test(n)))
    throw Error("仓库清单格式错误");
  return names.map(normalize);
}
export function scope(fixed: string[], c: Catalog) {
  return [...new Set([...fixed.filter((n) => !owned(n, c)), ...index(c).filter((n) => owned(n, c))])];
}

const fields =
  "databaseId nameWithOwner createdAt pullRequests(first:1,orderBy:{field:CREATED_AT,direction:DESC}){nodes{number}}";
type Entry = { id: number; latest: number; fresh: boolean };
function entry(r: any, c: Catalog) {
  const latest = r.pullRequests.nodes[0]?.number ?? 0;
  if (
    !REPO.test(r.nameWithOwner) ||
    !Number.isSafeInteger(r.databaseId) ||
    r.databaseId < 1 ||
    !Number.isSafeInteger(latest) ||
    latest < 0 ||
    !Number.isFinite(Date.parse(r.createdAt))
  )
    throw Error("仓库资料不完整");
  return {
    id: r.databaseId,
    latest,
    fresh: owned(r.nameWithOwner, c) && Date.parse(r.createdAt) >= Date.parse(c.since),
  };
}
export async function discover(c: Catalog, repos: string[], graphql: Graph) {
  const fixed = repos.filter((n) => !owned(n, c));
  const org = new Map<string, Entry>(),
    known = new Map<string, Entry>();
  let after: string | undefined, count: number | undefined;
  const pages = new Set<string>();
  do {
    const { organization: o } = await graphql(
      "query($after:String){organization(login:" +
        JSON.stringify(c.organization) +
        "){login databaseId repositories(first:100,after:$after,orderBy:{field:NAME,direction:ASC}){totalCount pageInfo{hasNextPage endCursor} nodes{" +
        fields +
        "}}}}",
      after,
    );
    if (o?.databaseId !== c.id || normalize(o.login) !== normalize(c.organization))
      throw Error("GitHub 组织身份不匹配");
    const { nodes, totalCount, pageInfo } = o.repositories;
    if (count !== undefined && count !== totalCount) throw Error("仓库数量在分页期间有变动");
    count = totalCount;
    for (const r of nodes) {
      if (!owned(r.nameWithOwner, c)) throw Error("拒绝加入组织外仓库");
      org.set(normalize(r.nameWithOwner), entry(r, c));
    }
    if (!pageInfo.hasNextPage) break;
    after = pageInfo.endCursor;
    if (!after || pages.has(after)) throw Error("组织仓库分页不完整");
    pages.add(after);
  } while (after);
  if (org.size !== count || new Set([...org.values()].map((x) => x.id)).size !== count)
    throw Error("组织仓库清单不完整");
  for (let i = 0; i < fixed.length; i += 40) {
    const batch = fixed.slice(i, i + 40);
    const query = batch
      .map((name, j) => {
        const [owner, repo] = name.split("/");
        return (
          "r" + j + ":repository(owner:" + JSON.stringify(owner) + ",name:" + JSON.stringify(repo) + "){" + fields + "}"
        );
      })
      .join(" ");
    try {
      const data = await graphql("query{" + query + "}");
      for (const [j, name] of batch.entries()) {
        const r = data["r" + j];
        if (r && normalize(r.nameWithOwner) === name) known.set(name, entry(r, c));
      }
    } catch {
      /* A missing fixed repo must not prevent discovery. The normal reader retries those individually. */
    }
  }
  for (const pair of org) known.set(...pair);
  const names = [...new Set([...fixed, ...org.keys()])];
  if (!names.length) throw Error("拒绝空仓库清单");
  const old = index(c);
  if (names.length !== old.length || names.some((n) => !old.includes(n))) {
    const tmp = c.file + "." + randomUUID();
    writeFileSync(tmp, JSON.stringify(names, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    renameSync(tmp, c.file);
  }
  return { names, known };
}
