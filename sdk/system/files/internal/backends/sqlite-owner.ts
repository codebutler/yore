// A SQLite lock is released by the OS on process death. The sidecar contains
// no document data; its unguessable owner id is stored in session metadata.
// This keeps process observation below the shared session-recovery policy.
// @ts-expect-error -- Bun runtime leaf, intentionally absent from browser globals.
import { Database } from "bun:sqlite";

type Connection = { exec(sql: string): unknown; close(): void };
type Runtime = { file(path: string): { exists(): Promise<boolean>; delete(): Promise<void> } };
const runtime = () => (globalThis as typeof globalThis & { Bun: Runtime }).Bun;
const ownerPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function createSqliteOwner(databasePath: string) {
  const id = crypto.randomUUID();
  const pathFor = (owner: string) => `${databasePath}.owner-${owner}`;
  let connection: Connection | null = null;
  let disposal: Promise<void> | null = null;
  return {
    id,
    acquire() {
      if (disposal) throw new Error("SQLite filesystem owner is disposed");
      if (connection) return;
      const opened: Connection = new Database(pathFor(id), { create: true, strict: true });
      try {
        opened.exec("BEGIN EXCLUSIVE");
        connection = opened;
      } catch (error) {
        opened.close();
        throw error;
      }
    },
    async alive(owners: readonly string[]): Promise<Set<string>> {
      if (!connection) throw new Error("SQLite filesystem owner is not acquired");
      const alive = new Set<string>([id]);
      for (const owner of new Set(owners)) {
        if (owner === id || !ownerPattern.test(owner)) continue;
        const path = pathFor(owner);
        if (!(await runtime().file(path).exists())) continue;
        let probe: Connection;
        try {
          probe = new Database(path, { create: false, strict: true });
        } catch (error) {
          // A concurrently retiring owner may unlink its own lock after exists().
          if (!(await runtime().file(path).exists())) continue;
          throw error;
        }
        try {
          try {
            probe.exec("BEGIN EXCLUSIVE");
            probe.exec("ROLLBACK");
          } catch (error) {
            const code =
              typeof error === "object" && error !== null && "code" in error
                ? error.code
                : undefined;
            if (code !== "SQLITE_BUSY") throw error;
            alive.add(owner);
          }
        } finally {
          probe.close();
        }
      }
      return alive;
    },
    dispose(): Promise<void> {
      if (disposal) return disposal;
      disposal = (async () => {
        if (!connection) return;
        const owned = connection;
        connection = null;
        owned.close();
        await runtime().file(pathFor(id)).delete();
      })();
      return disposal;
    },
  };
}
