import { mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
export function acquireLock(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, "worker.lock");
  try {
    mkdirSync(path, { mode: 0o700 });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    let pid;
    try {
      pid = Number(readFileSync(join(path, "pid"), "utf8"));
    } catch {
      throw new Error("already_running_or_lock_incomplete");
    }
    if (!Number.isInteger(pid) || pid < 1) throw new Error("invalid_worker_lock");
    try {
      process.kill(pid, 0);
      throw new Error("already_running");
    } catch (e) {
      if (e.code !== "ESRCH") throw e;
    }
    rmSync(path, { recursive: true });
    mkdirSync(path, { mode: 0o700 });
  }
  writeFileSync(join(path, "pid"), String(process.pid), {
    mode: 0o600,
    flag: "wx",
  });
  return () => rmSync(path, { recursive: true, force: true });
}
