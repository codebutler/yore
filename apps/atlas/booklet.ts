// Print Trip…'s pagination (print.ts): the itinerary split into pages of at
// most STEPS_PER_PAGE rows, each page carrying the stretch of road its rows
// drive, so its strip ribbon (ribbon.ts layoutRibbonRange) covers exactly
// that stretch. Pure and headless (bun-tested in booklet.test.ts).
//
// Every step is on exactly one page, in order: page k holds steps
// [k × perPage, (k + 1) × perPage), except that a last page of fewer than
// MIN_TAIL steps joins the page before it (which then holds up to
// perPage + MIN_TAIL − 1) — no strip page for a lone arrival. A page's miles run from its first step's
// start to the next page's first step (the last page: the trip's end), so
// the pages' miles meet end to end and every step's stretch lies inside its
// page's.

import { must } from "./must.ts";
import type { Itinerary } from "./itinerary.ts";
import { MI } from "./ribbon.ts";

/** The most itinerary rows one strip page holds. */
export const STEPS_PER_PAGE = 16;
/** The fewest steps a last page holds on its own; fewer join the page before. */
export const MIN_TAIL = 4;

/** One strip page: steps [from, to) and the miles they drive. */
export interface BookletPage {
  from: number;
  to: number;
  startMiles: number;
  endMiles: number;
}

/** The itinerary's strip pages (none for an itinerary with no steps). */
export function bookletPages(it: Itinerary, perPage = STEPS_PER_PAGE): BookletPage[] {
  const n = it.steps.length;
  const size = Math.max(1, Math.floor(perPage));
  const pages: BookletPage[] = [];
  const startOf = (i: number) => must(it.steps[i], "it.steps[i]").totalMeters / MI;
  // The trip's end: its length, or past its last stretch should a step run on.
  const last = it.steps.at(-1);
  const end = Math.max(it.meters, last ? last.totalMeters + last.legMeters : 0) / MI;
  for (let from = 0; from < n; from += size) {
    let to = Math.min(n, from + size);
    if (n - to > 0 && n - to < MIN_TAIL) to = n;
    pages.push({ from, to, startMiles: startOf(from), endMiles: to < n ? startOf(to) : end });
    if (to === n) break;
  }
  return pages;
}
