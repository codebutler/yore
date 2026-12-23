// What a player's address is on a native host: the file it names, where that is
// known, and bytes otherwise. A film on the web is put into a file first: there
// is no telling how large it is.
import { openAsBlob } from "node:fs";
import { mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { blobFile, createBlobAddress, fileBlobAt, noteBlobFile } from "../blob-files.ts";
import type { FilmSource } from "./film.ts";

export interface LoadedFilm {
  readonly film: FilmSource;
  /** The address its sound is played from. */
  readonly sound: string;
  /** Once nobody plays it. */
  release(): Promise<void>;
}

async function reply(address: string, signal: AbortSignal): Promise<Response> {
  const response = await fetch(address, { signal });
  if (!response.ok) throw new Error(`The film could not be read: HTTP ${String(response.status)}`);
  return response;
}

/** `read`: an asset of the program's own, by its path. `folder`: where a film
 *  of the web is kept while it is there. */
export function filmLoader(
  read: (path: string, signal: AbortSignal) => Promise<Uint8Array>,
  folder = tmpdir(),
): (address: string, signal: AbortSignal) => Promise<LoadedFilm> {
  const nothing = () => Promise.resolve();
  return async (address, signal) => {
    const blob = fileBlobAt(address);
    const file = blob && blobFile(blob);
    if (file) return { film: file, sound: address, release: nothing };
    const kind = /^([a-z][a-z0-9+.-]*):/i.exec(address)?.[1]?.toLowerCase();
    if (kind === undefined)
      return { film: await read(address, signal), sound: address, release: nothing };
    if (kind === "blob" || kind === "data") {
      const film = new Uint8Array(await (await reply(address, signal)).arrayBuffer());
      return { film, sound: address, release: nothing };
    }
    if (kind !== "http" && kind !== "https")
      throw new Error(`A film cannot be played from a ${kind}: address`);
    const own = await mkdtemp(join(folder, "yore-film-"));
    const forget = () => rm(own, { recursive: true, force: true });
    try {
      const path = join(own, "film");
      const { body } = await reply(address, signal);
      const into = await open(path, "wx", 0o600);
      try {
        for await (const part of (body ?? []) as AsyncIterable<Uint8Array>)
          await into.writeFile(part);
      } finally {
        await into.close();
      }
      signal.throwIfAborted();
      const kept = await openAsBlob(path);
      noteBlobFile(kept, path);
      const made = createBlobAddress(kept);
      return {
        film: path,
        sound: made.address,
        release() {
          made.release();
          return forget();
        },
      };
    } catch (error) {
      await forget();
      throw error;
    }
  };
}
