// Keeps linked address-book cards current from YoreNet presence: whenever
// someone the address book links is seen (their signed hello carries their
// My Card), their card's published copy follows. Runs on main for the whole
// session (boot starts it), whether or not Cards is open. A hello with no
// card says nothing about it (an invisible user, a desktop from before My
// Cards), so a linked card keeps what its person last published; an empty
// card says they cleared it.

import { readLocalStorage } from "../../../platform/storage.ts";
import type { ContactCard } from "../../identity/internal/contact-card.ts";
import type { AddressBookCard } from "./model.ts";

// localStorage["yore.contacts.followDebug"]="1" traces each look.
const debug = (): boolean => readLocalStorage("yore.contacts.followDebug") === "1";

/** One person on YoreNet, as the roster has them. */
export interface SeenPerson {
  readonly pubkey: string;
  readonly screenName: string;
  readonly card: ContactCard | null;
}

/** What following needs: who is online, the address book, and its writer. */
export interface FollowDeps {
  /** Everyone online now, and each change of it. */
  readonly roster: {
    get(): readonly SeenPerson[];
    on(fn: () => void): () => void;
  };
  /** Each change of the address book (a card newly linked looks at once). */
  readonly cards: { on(fn: () => void): () => void };
  load(): Promise<unknown>;
  findByPubkey(pubkey: string): AddressBookCard | null;
  /** Record what `pubkey` publishes; true when their card changed. */
  notePublished(pubkey: string, card: ContactCard | null, screenName: string): Promise<boolean>;
}

/** The desktop's own: the presence roster and the address book. */
async function desktopDeps(): Promise<FollowDeps> {
  const { buddies } = await import("../../presence/internal/roster.ts");
  const book = await import("./book.ts");
  return {
    roster: { get: () => buddies.get(), on: (fn) => buddies.on(fn) },
    cards: { on: (fn) => book.cards.on(fn) },
    load: book.load,
    findByPubkey: book.findByPubkey,
    notePublished: book.notePublished,
  };
}

/** Follow presence until the returned function stops it. Each pass looks at
 *  everyone online; one whose card says nothing new changes nothing (the
 *  address book compares), so a pass per heartbeat costs a lookup each. */
export function followPresence(given?: FollowDeps): () => void {
  let stopped = false;
  // Read through a call: the loop awaits, and `stop()` may run meanwhile.
  const halted = () => stopped;
  let chain: Promise<void> = Promise.resolve();
  const offs: (() => void)[] = [];
  const pass = (deps: FollowDeps) => {
    chain = chain
      .then(async () => {
        const roster = deps.roster.get();
        if (halted() || roster.length === 0) return;
        await deps.load();
        for (const person of roster) {
          if (halted()) return;
          if (!person.card || !deps.findByPubkey(person.pubkey)) continue;
          const changed = await deps.notePublished(person.pubkey, person.card, person.screenName);
          if (debug())
            console.debug(
              "[contacts-follow]",
              person.pubkey.slice(0, 8),
              changed ? "updated" : "same",
            );
        }
      })
      .catch((error: unknown) => {
        console.warn("[contacts-follow] could not update the address book:", error);
      });
  };
  const start = (deps: FollowDeps) => {
    if (stopped) return;
    offs.push(
      deps.roster.on(() => {
        pass(deps);
      }),
    );
    // A card linked to someone already online catches up without waiting
    // for their next hello. A change this pass makes passes again, and
    // finds nothing new.
    offs.push(
      deps.cards.on(() => {
        pass(deps);
      }),
    );
    pass(deps);
  };
  if (given) start(given);
  else
    void desktopDeps().then(start, (error: unknown) => {
      console.warn("[contacts-follow] could not start:", error);
    });
  return () => {
    stopped = true;
    for (const off of offs) off();
  };
}
