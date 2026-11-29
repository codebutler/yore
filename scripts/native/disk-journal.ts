import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import type { DiskJournalHost } from "../../sdk/platform/disk-journal-host.ts";

/** Linux's disk chunks as files under the profile: one directory per mode,
 *  one file per chunk path (encoded). A chunk is written to a temporary name
 *  and renamed, so a crash never leaves half a chunk under its real name. */
export function createNativeDiskJournal(profile: string): DiskJournalHost {
  const root = `${profile}/linux-disk`;
  const dir = (mode: string) => {
    if (!/^[a-z0-9-]+$/.test(mode)) throw new Error(`Linux disk mode is not a name: ${mode}`);
    return `${root}/${mode}`;
  };
  const file = (mode: string, path: string) => {
    if (typeof path !== "string" || !path || path === "." || path === "..")
      throw new Error("Linux disk chunk path is not a name");
    return `${dir(mode)}/${encodeURIComponent(path)}`;
  };
  return {
    async write(mode, chunks) {
      const targets = chunks.map(({ path }) => file(mode, path));
      await mkdir(dir(mode), { recursive: true, mode: 0o700 });
      for (const [index, { blob }] of chunks.entries()) {
        const target = targets.at(index);
        if (target === undefined) throw new Error("Linux disk chunk target is absent");
        const temporary = `${target}.writing`;
        await writeFile(temporary, new Uint8Array(await blob.arrayBuffer()));
        await rename(temporary, target);
      }
    },
    async read(mode, path) {
      try {
        return new Blob([await readFile(file(mode, path))]);
      } catch (error) {
        if ((error as { code?: string }).code === "ENOENT") return undefined;
        throw error;
      }
    },
    async delete(mode) {
      await rm(dir(mode), { recursive: true, force: true });
    },
    async close() {},
  };
}
