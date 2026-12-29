// Several computers may announce one key; what is asked of the key goes to one
// of them (lobby.ts, getRoster). Pure.
import { HEARTBEAT_MS } from "./protocol.ts";

export interface Announced {
  readonly peerId: string;
  readonly pubkey: string;
  /** When it was heard last. */
  readonly ts: number;
}

/** A computer that others of its key have been heard so much later than has
 *  missed a heartbeat: it is on its way out. */
const MISSED_MS = HEARTBEAT_MS * 1.5;

/** One of each key: the one it was before (`chosen`, peer ids by key) for as
 *  long as that is heard, else the one heard last. */
export function chooseComputers<T extends Announced>(
  heard: readonly T[],
  chosen: ReadonlyMap<string, string>,
): T[] {
  const newest = new Map<string, T>();
  for (const one of heard) {
    const other = newest.get(one.pubkey);
    if (!other || one.ts >= other.ts) newest.set(one.pubkey, one);
  }
  return [...newest.values()].map((last) => {
    const before = heard.find(
      (one) => one.pubkey === last.pubkey && one.peerId === chosen.get(one.pubkey),
    );
    return before && last.ts - before.ts < MISSED_MS ? before : last;
  });
}
