// A durable metadata store mirrored in memory. One tab owns a profile
// (#2568), so nothing else changes the rows: reads are answered from indexed
// tables in memory, and each write transaction commits to the durable store
// first, then to the mirror. A metadata read is then a map lookup instead of
// an IndexedDB transaction of its own.

import { createMemoryMetaStore, type MemoryMetaStore } from "./memory-tree-store.ts";
import { META_KEY_PATHS, type MetaStore, type MetaStoreName } from "./tree-store.ts";

const STORES = Object.keys(META_KEY_PATHS) as MetaStoreName[];

export function createMirroredMetaStore(durable: MetaStore): MetaStore {
  let mirror: Promise<MemoryMetaStore> | null = null;
  const open = () =>
    (mirror ??= (async () => {
      const memory = createMemoryMetaStore(
        {},
        {
          persist: (ops, strict) =>
            durable.transact(
              "readwrite",
              async (tx) => {
                for (const op of ops)
                  if (op.kind === "put") await tx.put(op.store, op.value as never);
                  else await tx.delete(op.store, op.key);
              },
              { durable: strict },
            ),
        },
      );
      await durable.transact("readonly", async (tx) => {
        for (const store of STORES) memory.seed(store, await tx.getAll(store));
      });
      return memory;
    })().catch((error: unknown) => {
      mirror = null;
      throw error;
    }));
  return {
    async transact(mode, operation, options) {
      return (await open()).transact(mode, operation, options);
    },
    async close() {
      mirror = null;
      await durable.close();
    },
  };
}
