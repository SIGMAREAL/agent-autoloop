// Local operator entry. The file owner is authenticated by the OS and cannot select a different caller.
import { policy, assign, requireRight, roles } from "../../../platforms/core/rbac.mjs";
import { readFileSync } from "node:fs";
const [path, command, target, role] = process.argv.slice(2);
const p = policy(path),
  actor = p.operator;
if (command === "list") {
  requireRight(path, actor, "roles");
  console.log(JSON.stringify({ roles, owner: p.owner, assignments: p.roles, scopes: p.routes }));
} else if (command === "set") console.log(JSON.stringify(assign(path, actor, target, role)));
else if (command === "audit") {
  requireRight(path, actor, "audit");
  console.log(
    readFileSync(path + ".audit", "utf8")
      .trim()
      .split("\n")
      .slice(-100)
      .join("\n"),
  );
} else throw Error("unknown_permission_command");
