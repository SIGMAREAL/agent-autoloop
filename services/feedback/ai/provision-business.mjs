// Run only as the local operator. Keep the signing key here and export a public verification policy.
import { readFileSync, writeFileSync, existsSync, lstatSync } from "node:fs";
import { generateKeyPairSync, createPublicKey } from "node:crypto";
import { policy, requireRight } from "../../../platforms/core/rbac.mjs";
process.umask(0o077);
const [file, catalogFile, dest, publicFile] = process.argv.slice(2);
const p = policy(file);
requireRight(file, p.operator, "configuration");
const catalog = JSON.parse(readFileSync(catalogFile, "utf8"));
const actions = catalog.map((r) => r.action);
if (new Set(actions).size !== catalog.length || !actions.includes("invitations.create")) throw Error("invalid_catalog");
let privateKey;
if (existsSync(dest)) {
  const s = lstatSync(dest);
  if (!s.isFile() || s.uid !== process.getuid() || s.mode & 0o077) throw Error("invalid_key_file");
  privateKey = JSON.parse(readFileSync(dest, "utf8")).privateKey;
} else privateKey = generateKeyPairSync("ed25519").privateKey.export({ format: "pem", type: "pkcs8" });
const pub = createPublicKey(privateKey).export({ format: "jwk" });
if (pub.crv !== "Ed25519") throw Error("wrong_key");
const publicKey = Buffer.from(pub.x, "base64url").toString("hex");
const { realm, platform, actor } = p.operator;
const actors = [{ realm, platform, actor, actions }];
for (const [key, role] of Object.entries(p.roles)) {
  const [app, member] = key.split(":");
  if (app !== realm || member === actor || !["admin", "operations"].includes(role)) continue;
  actors.push({ platform, realm, actor: member, actions: role === "admin" ? actions : ["invitations.create"] });
}
writeFileSync(dest, JSON.stringify({ origin: "https://api.petwins.site", privateKey, catalog }), { mode: 0o600 });
writeFileSync(publicFile, JSON.stringify({ publicKey, actions, actors }), { mode: 0o600 });
console.log("已准备", actors.length, "个授权主体，", actions.length, "个操作。");
