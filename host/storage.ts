import { realpathSync, statfsSync, statSync } from "node:fs";
import { dirname } from "node:path";

// File sizes are observations outside the read transaction. Never scan facts or checkpoint the WAL for status.
export function storageOf(databaseFile: string) {
  const size = (file: string, optional = false) => {
    try {
      return statSync(file).size;
    } catch (error) {
      return optional && (error as NodeJS.ErrnoException).code === "ENOENT" ? 0 : null;
    }
  };
  let availableBytes: number | null = null;
  try {
    const { bavail, bsize } = statfsSync(dirname(realpathSync(databaseFile)));
    if (bavail >= 0 && bsize > 0) availableBytes = bavail * bsize;
  } catch {
    // A filesystem that cannot report space must not break the owner's state query.
  }
  return { databaseBytes: size(databaseFile), walBytes: size(databaseFile + "-wal", true), availableBytes };
}
