// Keeps linked address-book cards current from YoreNet presence: whenever
// someone the address book links is seen (their signed hello, with their
// My Card when they publish one), their card's published copy follows. Runs
// on main for the whole session (boot starts it), whether or not Cards is
// open; a card whose person is offline keeps what they last published.

import { readLocalStorage } from "../../../platform/storage.ts";
import { buddies } from "../../presence/internal/roster.ts";
import { findByPubkey, load, notePublished } from "./book.ts";

// localStorage["yore.contacts.followDebug"]="1" traces each look.
const debug = (): boolean => readLocalStorage("yore.contacts.followDebug") === "1";

/** Follow presence until the returned function stops it. */
export function followPresence(): () => void {
  let stopped = false;
  let chain: Promise<void> = Promise.resolve();
  const seen = new Map<string, string>();
  const stop = buddies.on((roster) => {
    if (stopped || roster.length === 0) return;
    chain = chain
      .then(async () => {
        await load();
        for (const entry of roster) {
          if (stopped) return;
          if (!findByPubkey(entry.pubkey)) continue;
          // One hello every fifteen seconds says the same thing: look only
          // when it says something new.
          const said = JSON.stringify([entry.screenName, entry.card]);
          if (seen.get(entry.pubkey) === said) continue;
          seen.set(entry.pubkey, said);
          const changed = await notePublished(entry.pubkey, entry.card, entry.screenName);
          if (debug())
            console.debug(
              "[contacts-follow]",
              entry.pubkey.slice(0, 8),
              changed ? "updated" : "same",
            );
        }
      })
      .catch((error: unknown) => {
        console.warn("[contacts-follow] could not update the address book:", error);
      });
  });
  return () => {
    stopped = true;
    stop();
  };
}
