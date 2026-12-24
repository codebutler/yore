// What the Chooser has to put to the user next: one sheet at a time.
import type { NearbyKind, NearbyKindId, NearbyThing } from "../../../../sdk/system/nearby.ts";

/** A thing that waits to be told something, or says why it failed. */
export interface Ask {
  readonly kind: NearbyKindId;
  readonly thing: NearbyThing;
  /** The same for as long as the same is asked: how much of a code is typed
   *  does not change it. */
  readonly key: string;
}

const askOf = (kind: NearbyKindId, thing: NearbyThing): Ask => {
  const { id, question, why } = thing;
  const asked = question?.kind === "type-there" ? { ...question, typed: 0 } : question;
  return { kind, thing, key: JSON.stringify([kind, id, asked, why]) };
};

/** What is asked now: what was (`last`, its key) for as long as it is, then
 *  the next. */
export function nextAsk(kinds: readonly NearbyKind[], last: string): Ask | null {
  const asks = kinds.flatMap(({ id, things }) =>
    things
      .filter(({ question, why }) => question !== null || why !== null)
      .map((thing) => askOf(id, thing)),
  );
  return asks.find(({ key }) => key === last) ?? asks[0] ?? null;
}
