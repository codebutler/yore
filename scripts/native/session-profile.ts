import { lstat, unlink } from "node:fs/promises";
import { resolve } from "node:path";

export const SESSION_DATABASES = [
  "yore-preferences.sqlite3",
  "yore-identity.sqlite3",
  "yore-user-fs.sqlite3",
  "yore-service-storage.sqlite3",
] as const;

/** Called by the launcher only after the session has exited naturally. Never
 * recurse through a profile or touch imported host files / unknown content. */
export async function resetNativeProfile(profile: string): Promise<void> {
  const root = await lstat(profile);
  if (!root.isDirectory() || root.isSymbolicLink())
    throw new Error("Reset requires a real profile directory");
  const files: string[] = [];
  for (const database of SESSION_DATABASES) {
    for (const suffix of ["", "-wal", "-shm", "-journal"]) {
      const path = resolve(profile, database + suffix);
      try {
        const stat = await lstat(path);
        if (!stat.isFile() || stat.isSymbolicLink())
          throw new Error(`Refusing to reset non-file database: ${path}`);
        files.push(path);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
  }
  for (const path of files) await unlink(path);
}
