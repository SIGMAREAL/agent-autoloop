// A stalled or killed supervisor cannot leave a second receiver alive.
import { readFileSync } from "node:fs";
const { FLEET_PERMIT: path, FLEET_SESSION: session } = process.env;
function check() {
  try {
    const lease = JSON.parse(readFileSync(path, "utf8"));
    if (lease.session === session && lease.expires > Date.now() && lease.expires - Date.now() <= 45000) return;
  } catch {}
  process.exit(74);
}
check();
setInterval(check, 500).unref();
