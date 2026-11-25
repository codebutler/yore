// scripts/atlas/businesses/years.ts — which street discs place each listing
// year (spec ruling 4): the nearest TIGER street year first, then the other
// neighbour; a tie in distance goes to the earlier year. 2000 keeps Select
// Phone's own coordinates and needs no disc. Headless.

import type { ListingYear } from "./read.ts";

/** The published street discs the geocoder may use. */
export const STREET_YEARS = [1992, 1999, 2000] as const;

/** The discs a listing year is geocoded against, in the order tried. */
export function discOrder(year: ListingYear): number[] {
  switch (year) {
    case 1995:
      return [1992, 1999];
    case 1996:
      return [1999, 1992];
    case 1997:
    case 1998:
    case 1999:
      return [1999, 2000];
    case 2000:
      // Select Phone carries its own coordinates; a row without them is
      // placed on the 2000 disc, then 1999.
      return [2000, 1999];
    case 2002:
      return [2000, 1999];
  }
}
