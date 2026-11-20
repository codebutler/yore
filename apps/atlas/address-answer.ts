// apps/atlas/address-answer.ts
// What a street-address lookup answers (address-search.ts runs it in the
// routing worker) and the sentence each empty answer reads, for Find and the
// stop fields. Kept apart from the search so the page imports none of the
// worker's TIGER code.

import type { Hit } from "./search-index.ts";

/** `hits` detail: "Clinton, CT 06413", plus " · approx." for an imputed range. */
export type AddressAnswer =
  | { kind: "hits"; hits: Hit[] }
  | { kind: "notFound"; year: number }
  | { kind: "needLocality" }
  | { kind: "noAddressData"; year: number }
  | { kind: "needTiger" };

export const NEED_TIGER_TEXT = "Street addresses need a TIGER edition — choose one in Layers.";
export const NEED_LOCALITY_TEXT = "Add a town or ZIP code to find a street address.";

/** The sentence for an answer that found nothing to list; null for hits. */
export function addressNote(a: AddressAnswer): string | null {
  switch (a.kind) {
    case "hits":
      return null;
    case "notFound":
      return `Not found in the ${String(a.year)} map`;
    case "needLocality":
      return NEED_LOCALITY_TEXT;
    case "noAddressData":
      return `The installed ${String(a.year)} disc has no street addresses.`;
    case "needTiger":
      return NEED_TIGER_TEXT;
  }
}
