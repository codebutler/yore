// Who of the neighbors is known here, and how much all the others may store.
//
// The others have one room together: whoever comes back under another name or
// over another connection finds it as full as it was. It is counted by the
// files that are still here, over restarts too, until the owner removes them or
// turns file sharing off and on.

import { YoreError } from "../../../std/errors.ts";
import { programDatabase } from "../../database.ts";
import { SELF } from "../../yorenet/internal/fabric.ts";
import { getIdentitySync } from "../identity.ts";
import { provenKey } from "./lobby.ts";

/** What all who are not known may store here together. */
export const STRANGERS_BYTES = 100 * 1024 * 1024;
/** What a file counts for at least, so that no number of tiny ones is free. */
const LEAST = 16 * 1024;
/** How often the files are looked for again while there is no room. */
const RECOUNT_MS = 5_000;

let warned = false;

/** The Buddy List as Buzz writes it. */
const buddies = programDatabase("chat");
interface Buddy {
  readonly screenName?: unknown;
  readonly blocked?: unknown;
}
const isWelcome = (buddy: Buddy | null) => buddy !== null && buddy.blocked !== true;

/** Everybody on the Buddy List who is not blocked. */
export async function knownPeople(): Promise<{ pubkey: string; name: string }[]> {
  return (await buddies.entries<Buddy>("buddies"))
    .filter(([, buddy]) => isWelcome(buddy))
    .map(([pubkey, { screenName }]) => ({
      pubkey,
      name: typeof screenName === "string" ? screenName : "",
    }));
}

/** Whether the neighbor on this connection is this computer, another of the
 *  owner's, or on the Buddy List. Only the key it has proven counts: not its
 *  name, nor a key it only claims. */
export async function isKnown(peerId: string | typeof SELF): Promise<boolean> {
  if (peerId === SELF) return true;
  const key = provenKey(peerId);
  if (!key) return false;
  if (key === getIdentitySync()?.pubkey) return true;
  try {
    return isWelcome(await buddies.get<Buddy>("buddies", key));
  } catch (error) {
    // Once: this is asked for every piece of a file.
    if (!warned) console.warn("[net-fs/host] no buddy list:", error);
    warned = true;
    return false;
  }
}

/** What the room needs of the filesystem. */
interface StrangerFiles {
  /** Where the file with this id is now; null when it is gone. `path` is where
   *  it was, and `size` how long: some disks do not find a file by its id
   *  alone, or give it another one when they are there again. */
  find(id: string, path: string, size: number): Promise<string | null>;
  /** The list as it was last saved, or null. */
  read(): Promise<string | null>;
  save(list: string): Promise<unknown>;
}

/** Room taken for one file. */
export interface Share {
  /** The file at `path` is `id` now, so long; it counts until it is gone. */
  kept(id: string, path: string, bytes: number): Promise<void>;
  /** Gives back what was taken and not kept. */
  free(): void;
}

export class StrangerRoom {
  readonly #files: StrangerFiles;
  readonly #now: () => number;
  /** What each file counts for, by id, and where it was last. */
  readonly #kept = new Map<string, { size: number; path: string }>();
  /** Taken for files that are on their way. */
  #held = 0;
  #loaded: Promise<void> | null = null;
  #saved: Promise<unknown> = Promise.resolve();
  #counting: Promise<void> | null = null;
  #counted = -Infinity;

  constructor(files: StrangerFiles, now = () => performance.now()) {
    this.#files = files;
    this.#now = now;
  }

  /** Takes room for a file of up to `bytes`; throws ENOSPC when there is none. */
  async take(bytes: number): Promise<Share> {
    await this.#load();
    let held = Math.max(bytes, LEAST);
    if (!this.#fits(held)) {
      await this.#recount();
      if (!this.#fits(held)) throw new YoreError("ENOSPC", "ENOSPC");
    }
    this.#held += held;
    const free = () => {
      this.#held -= held;
      held = 0;
    };
    return {
      free,
      kept: (id, path, size) => {
        this.#kept.set(id, { size: Math.max(size, LEAST), path });
        free();
        return this.#save();
      },
    };
  }

  /** Begins anew: what is here by now counts no more. */
  async reset(): Promise<void> {
    // After a list that is just being read; one that cannot be is given up.
    await this.#loaded?.catch(() => {});
    this.#loaded = Promise.resolve();
    this.#kept.clear();
    await this.#save();
  }

  #fits(bytes: number): boolean {
    let used = this.#held + bytes;
    for (const { size } of this.#kept.values()) used += size;
    return used <= STRANGERS_BYTES;
  }

  #load(): Promise<void> {
    return (this.#loaded ??= this.#read().catch((error: unknown) => {
      this.#loaded = null;
      throw error;
    }));
  }

  async #read(): Promise<void> {
    const list = JSON.parse((await this.#files.read()) ?? "[]") as [string, number, string][];
    for (const [id, size, path] of list) this.#kept.set(id, { size, path });
  }

  /** Forgets the files that are gone, and notes where the others are. */
  #recount(): Promise<void> {
    if (this.#counting) return this.#counting;
    if (this.#now() - this.#counted < RECOUNT_MS) return Promise.resolve();
    const count = async () => {
      let isNew = false;
      for (const [id, file] of this.#kept) {
        const path = await this.#files.find(id, file.path, file.size);
        if (path === file.path) continue;
        isNew = true;
        if (path === null) this.#kept.delete(id);
        else this.#kept.set(id, { ...file, path });
      }
      if (isNew) await this.#save();
    };
    return (this.#counting = count().finally(() => {
      this.#counting = null;
      this.#counted = this.#now();
    }));
  }

  #save(): Promise<void> {
    const saved = this.#saved
      .then(() =>
        this.#files.save(
          JSON.stringify([...this.#kept].map(([id, { size, path }]) => [id, size, path])),
        ),
      )
      .then(
        () => {},
        // It is counted here all the same, and saved with the next one.
        (error: unknown) => {
          console.warn("[net-fs/host] what strangers stored was not noted:", error);
        },
      );
    this.#saved = saved;
    return saved;
  }
}
