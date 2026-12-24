// Looks after the keyrings' files for as long as the desktop runs: each change
// is copied, and a file that came out broken is mended at once
// (keyring-files.ts). What could not be saved is in the keyring's memory then,
// and in nothing else: it is saved once that can be done.
import { mkdirSync, watch } from "node:fs";
import {
  requireRoom,
  tendKeyrings,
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
  /** The keyring's own name on the bus, which changes when it starts again:
   *  its memory is gone then. "" when there is none. */
  owner(): Promise<string>;
  /** Has the keyring write all it has in the one of that file. "nothing" when
   *  it has nothing there, or does not know that file. */
  saveAgain(name: string): Promise<"asked" | "locked" | "nothing">;
  /** Says it to the user: only when it is another than before. */
  tell(unsaved: Unsaved): void;
  readonly signal: AbortSignal;
  readonly againMs?: number;
  readonly write?: WriteWhole;
}

export function keepKeyrings(keeper: KeyringKeeper): void {
  const { folder, signal } = keeper;
  const tend = () => tendKeyrings(folder, keeper);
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
    const found = await tend();
    for (const name of found.renewed) unsaved.delete(name);
    const broken = [...found.mended.map(({ name }) => name), ...found.lost];
    const owner = await keeper.owner();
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
      const answer = await keeper.saveAgain(name);
      if (answer === "nothing") {
        unsaved.delete(name);
        if (end === "saved") end = "over";
      } else if (answer === "locked") why = "locked";
      else if ((await tend()).renewed.includes(name)) unsaved.delete(name);
    }
    if (unsaved.size) say(why);
    else if (["full", "locked", "failing"].includes(said)) say(end);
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
