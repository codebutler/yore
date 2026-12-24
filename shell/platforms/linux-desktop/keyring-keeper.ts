// Looks after the keyrings' files for as long as the desktop runs: each change
// is copied, and a file that came out broken is mended at once
// (keyring-files.ts). What could not be saved is in the keyring's memory then,
// and in nothing else: it is saved once that can be done.
import { mkdirSync, watch } from "node:fs";
import {
  requireRoom,
  isFileOf,
  notWrittenSince,
  setBrokenAside,
  tendKeyrings,
  type Tended,
  type WriteWhole,
} from "../../../sdk/platform/native/linux/keyring-files.ts";

/** oo7 does several things with a file it writes. */
const SETTLE_MS = 50;
const AGAIN_MS = 10_000;

/** "full", "locked" and "failing": passwords are not saved, and why, as far as
 *  that is known. "saved": they are now. "gone": they never will be. "over":
 *  there is no more to say about it. */
export type Unsaved = "full" | "locked" | "failing" | "saved" | "gone" | "over";

export interface KeyringKeeper {
  readonly folder: string;
  /** When each keyring was written: as the desktop has seen it so far. */
  readonly copies: Map<string, bigint>;
  /** The keyring's own name on the bus, which changes when it starts again: its
   *  memory is gone then. And when it started; null when there is none. */
  owner(): Promise<{ readonly name: string; readonly startedAt: number } | null>;
  /** Has the keyring write all it has in the one of that file. "nothing" when
   *  it has nothing there, or does not know that file. */
  saveAgain(name: string): Promise<"asked" | "locked" | "nothing">;
  /** Says it to the user: only when it is another than before. */
  tell(unsaved: Unsaved): void;
  /** Nothing is in the keyring's memory alone: each time it was looked. */
  settled?(): void;
  readonly signal: AbortSignal;
  readonly againMs?: number;
  readonly write?: WriteWhole;
}

/** Mends what is broken when the desktop comes, before the keyring starts if it
 *  is not there yet: it does not start with a broken file. */
export async function mendKeyrings(options: {
  readonly folder: string;
  readonly copies: Map<string, bigint>;
  /** The user has just logged in. */
  readonly atLogin: boolean;
  /** The paths of the collections that the keyring has in memory, and when it
   *  started; null when it does not run. */
  known(): Promise<{ readonly paths: readonly string[]; readonly startedAt: number } | null>;
  /** Has a keyring that runs start again. */
  restart(): Promise<unknown>;
  /** Says what became of the files. `startOver` puts those that are lost out of
   *  the keyring's way. `isLoaded`: the keyring has those that were mended, or
   *  will have them as it starts now. */
  tell(found: Tended, startOver: () => Promise<void>, isLoaded: boolean): void;
}): Promise<void> {
  const { folder, copies, atLogin } = options;
  const known = await options.known();
  // What it had when it was started the desktop's keeper sees to.
  if (known && !atLogin) return;
  // Before what is put back now, which looks the same.
  const notWritten = known ? notWrittenSince(folder, known.startedAt) : [];
  const found = await tendKeyrings(folder, known ? {} : { copies, atRest: true });
  // A keyring that came before the desktop has left out what it could not read,
  // and has in memory what broke since, in this session or one before: that is
  // the keeper's to save again.
  const isLeftOut = (now: typeof known) => (name: string) =>
    !now?.paths.some((path) => isFileOf(name, path));
  const mended = found.mended.filter(({ name }) => isLeftOut(known)(name));
  const lost = found.lost.filter(isLeftOut(known));
  const isAllLeftOut =
    mended.length === found.mended.length &&
    lost.length === found.lost.length &&
    notWritten.every(isLeftOut(known));
  const startOver = async () => {
    const now = await options.known();
    setBrokenAside(folder, lost.filter(isLeftOut(now)));
  };
  options.tell({ ...found, mended, lost }, startOver, isAllLeftOut);
  if (known && mended.length && isAllLeftOut) await options.restart();
}

export function keepKeyrings(keeper: KeyringKeeper): void {
  const { folder, signal } = keeper;
  const tend = (started?: number) =>
    tendKeyrings(folder, { ...keeper, ...(started === undefined ? {} : { started }) });
  /** What only the keyring of that name on the bus has. */
  const unsaved = new Map<string, string>();
  let said: Unsaved = "over";
  const say = (now: Unsaved) => {
    if (now === said || signal.aborted) return;
    said = now;
    keeper.tell(now);
  };
  const hasRoom = () => {
    try {
      requireRoom(folder, keeper.write);
      return true;
    } catch {
      return false;
    }
  };

  const look = async () => {
    const keyring = await keeper.owner();
    const owner = keyring?.name ?? "";
    const found = await tend(keyring?.startedAt);
    for (const name of found.renewed) unsaved.delete(name);
    const broken = [...found.mended.map(({ name }) => name), ...found.lost];
    for (const name of broken) {
      console.warn(`[keyring] ${name} was not saved`);
      if (owner) unsaved.set(name, owner);
    }
    let end: Unsaved = "saved";
    let why: Unsaved = "failing";
    for (const [name, holder] of unsaved) {
      if (holder !== owner) {
        unsaved.delete(name);
        end = "gone";
        continue;
      }
      if (!hasRoom()) {
        why = "full";
        continue;
      }
      const answer = await keeper.saveAgain(name).catch((error: unknown) => {
        console.warn(`[keyring] ${name} cannot be saved again:`, String(error));
        return "failed" as const;
      });
      if (answer === "nothing") {
        unsaved.delete(name);
        if (end === "saved") end = "over";
      } else if (answer === "locked") why = "locked";
      else if (answer === "asked" && (await tend()).renewed.includes(name)) unsaved.delete(name);
    }
    if (unsaved.size) say(why);
    else if (["full", "locked", "failing"].includes(said)) say(end);
    if (!unsaved.size && !signal.aborted) keeper.settled?.();
  };

  let timer: ReturnType<typeof setTimeout> | undefined;
  let isLooking = false;
  let isDue = false;
  const lookSoon = (ms: number) => {
    if (signal.aborted) return;
    if (isLooking) {
      isDue ||= ms === SETTLE_MS;
      return;
    }
    clearTimeout(timer);
    timer = setTimeout(() => {
      isLooking = true;
      look()
        .catch((error: unknown) => {
          console.warn("[keyring] its files are not looked after:", String(error));
        })
        .finally(() => {
          isLooking = false;
          if (isDue) {
            isDue = false;
            lookSoon(SETTLE_MS);
          } else if (unsaved.size) lookSoon(keeper.againMs ?? AGAIN_MS);
        });
    }, ms);
  };

  try {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const watcher = watch(folder, { persistent: false }, (_event, name) => {
      if (name === null || name.endsWith(".keyring")) lookSoon(SETTLE_MS);
    });
    watcher.on("error", (error) => {
      console.warn("[keyring] its files are not followed:", String(error));
    });
    signal.addEventListener("abort", () => {
      watcher.close();
      clearTimeout(timer);
    });
  } catch (error) {
    console.warn("[keyring] its files are not followed:", String(error));
  }
  // What was written since the desktop last looked.
  lookSoon(SETTLE_MS);
}
