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

// Supervised processes can only request a checkpoint. No service receives the cloud credential.
let next = 0;
const pending = new Map();
if (!process.send) throw Error("missing_supervisor");
process.on("message", (msg) => pending.get(msg?.persist)?.(msg.ok));
process.channel.unref();
globalThis.autoloopPersist = () =>
  new Promise((resolve, reject) => {
    check();
    const id = ++next;
    const settle = (ok) => {
      clearTimeout(timer);
      pending.delete(id);
      if (ok) {
        check();
        resolve();
      } else reject(Error("checkpoint_pending"));
    };
    const timer = setTimeout(() => settle(false), 22000);
    pending.set(id, settle);
    process.send({ persist: id }, (err) => {
      if (err) settle(false);
    });
  });
