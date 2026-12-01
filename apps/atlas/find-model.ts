// Find panel's pure half: flattens a search result into list rows (a header
// row per group, then its hits), and moves the selection over them, skipping
// headers. Headless (bun-tested); panels/find.ts is the view.
//
// A street address's answer (address-search.ts) arrives later, from the
// routing worker: its hits are the Addresses group, listed first (an
// address-shaped query means the address), and an answer with nothing to
// list is one dim, unselectable row saying why. Streets suggested while an
// address is typed (address-suggest.ts) join the Addresses group after its
// exact hits — first for an address-shaped query, after every other group
// otherwise — and stand in for the dim row (a bare "199 Cow" needs no town
// once a street is offered). A suggested street whose ranges cannot hold the
// typed number is listed dimmed, after those that can.

import { addressNote, type AddressAnswer } from "./address-answer.ts";
import type { StreetSuggestion } from "./address-suggest.ts";
import { atIndex } from "./must.ts";
import { routeDetail, type AlongRoute } from "./places/along-route.ts";
import type { Hit, HitKind, SearchResult } from "./search-index.ts";

export interface FindRow {
  /** The hit's id, or `hdr:<kind>` for a section header. */
  id: string;
  label: string;
  detail: string;
  marks: number[];
  header: boolean;
  hit: Hit | null;
  /** A suggested street that cannot hold the typed number: shown dimmed. */
  dim?: true;
}

export const GROUP_TITLES: Readonly<Record<HitKind, string>> = {
  cities: "Cities",
  places: "Places",
  businesses: "Businesses",
  highways: "Highways",
  streets: "Streets",
  former: "Former places",
  addresses: "Addresses",
  pins: "Pins",
  coordinates: "Coordinates",
};

/** The id of the dim row an address answer with nothing to list shows. */
export const ADDRESS_NOTE_ID = "note:addresses";

/** The suggestions the exact hits do not already list (same street, same town). */
function newSuggestions(hits: readonly Hit[], suggestions: readonly StreetSuggestion[]) {
  return suggestions.filter(
    (s) =>
      !hits.some(
        (h) => h.label === s.label && h.detail.split(" · ")[0] === s.detail.split(" · ")[0],
      ),
  );
}

/** The groups with the address answer placed first (after a typed
 *  coordinate): its hits as the Addresses group, or its note as one dim row.
 *  `suggestions` join the group (see the file header); `addressFirst` says
 *  whether the query is address-shaped. */
export function findRows(
  result: SearchResult,
  address?: AddressAnswer | null,
  suggestions: readonly StreetSuggestion[] = [],
  addressFirst = true,
): FindRow[] {
  const rows: FindRow[] = [];
  const groups = result.groups.slice();
  const exact = address?.kind === "hits" ? address.hits : [];
  const extra = newSuggestions(exact, suggestions);
  const items: Hit[] = [...exact, ...extra];
  const at =
    exact.length || addressFirst ? (groups[0]?.kind === "coordinates" ? 1 : 0) : groups.length;
  if (items.length) groups.splice(at, 0, { kind: "addresses", items });
  const dimmed = new Set<Hit>(extra.filter((s) => s.dim));
  // The dim row stays when every street offered is dimmed: the address
  // itself is "Not found" there.
  const note = address && !extra.some((x) => !x.dim) ? addressNote(address) : null;
  groups.forEach((g, i) => {
    if (note && i === at)
      rows.push({
        id: ADDRESS_NOTE_ID,
        label: note,
        detail: "",
        marks: [],
        header: true,
        hit: null,
      });
    rows.push({
      id: `hdr:${g.kind}`,
      label: GROUP_TITLES[g.kind],
      detail: "",
      marks: [],
      header: true,
      hit: null,
    });
    for (const h of g.items)
      rows.push({
        id: h.id,
        label: h.label,
        detail: h.detail,
        marks: h.marks,
        header: false,
        hit: h,
        ...(dimmed.has(h) ? { dim: true as const } : {}),
      });
  });
  if (note && groups.length <= at)
    rows.push({ id: ADDRESS_NOTE_ID, label: note, detail: "", marks: [], header: true, hit: null });
  return rows;
}

/** Matches in the list: the search's, the address answer's hits and the suggested streets. */
export function findTotal(
  result: SearchResult,
  address?: AddressAnswer | null,
  suggestions: readonly StreetSuggestion[] = [],
): number {
  const exact = address?.kind === "hits" ? address.hits : [];
  return result.total + exact.length + newSuggestions(exact, suggestions).length;
}

/** The first selectable row's id, or null; a dimmed street is never the first. */
export function firstHit(rows: readonly FindRow[]): string | null {
  return rows.find((r) => !r.header && !r.dim)?.id ?? null;
}

/** The hit one step up or down from `current` (clamped at the ends; none
 *  selected starts at the first). Headers are skipped. */
export function moveSelection(
  rows: readonly FindRow[],
  current: string | null,
  dir: 1 | -1,
): string | null {
  const hits = rows.filter((r) => !r.header);
  if (hits.length === 0) return null;
  const at = hits.findIndex((r) => r.id === current);
  if (at < 0) return atIndex(hits, 0).id;
  return atIndex(hits, Math.max(0, Math.min(hits.length - 1, at + dir))).id;
}

/** What "Go To" acts on: the selection, else the first hit. */
export function goToTarget(rows: readonly FindRow[], selected: string | null): Hit | null {
  const row =
    rows.find((r) => !r.header && r.id === selected) ?? rows.find((r) => !r.header && !r.dim);
  return row?.hit ?? null;
}

export function countLine(total: number): string {
  if (total === 0) return "No matches";
  return `${String(total)} ${total === 1 ? "match" : "matches"} · Enter goes to the first`;
}

/** Find's Along route choices (spec ruling 11): miles, 0 for Anywhere. */
export const ALONG_CHOICES: readonly { value: string; label: string }[] = [
  { value: "0", label: "Anywhere" },
  { value: "1", label: "Along route, within 1 mi" },
  { value: "5", label: "Along route, within 5 mi" },
  { value: "10", label: "Along route, within 10 mi" },
  { value: "25", label: "Along route, within 25 mi" },
];

/**
 * A result narrowed to the route (spec ruling 11): Cities and Former places
 * keep only hits within `miles` of the route, in route order, each detail
 * led by its mile; Places and Businesses come filtered and ordered from the
 * workers (with their full match counts). Highways, pins, coordinates and
 * addresses are left as they are. Then `limit` rows are shared out in group
 * order again.
 */
export function alongResult(
  result: SearchResult,
  along: AlongRoute,
  miles: number,
  limit: number,
  placesTotal = 0,
  businessesTotal = 0,
): SearchResult {
  let total = 0;
  let room = limit;
  const groups: SearchResult["groups"] = [];
  for (const g of result.groups) {
    let items = g.items;
    let count = items.length;
    if (g.kind === "cities" || g.kind === "former") {
      const placed: { hit: Hit; mile: number; off: number }[] = [];
      for (const h of items) {
        const at = along.locate(h.lon, h.lat, miles);
        if (at) placed.push({ hit: h, mile: at.miles, off: at.off });
      }
      placed.sort((a, b) => a.mile - b.mile);
      items = placed.map(({ hit, mile, off }) => ({
        ...hit,
        detail: routeDetail({ miles: mile, off }, hit.detail),
      }));
      count = items.length;
    } else if (g.kind === "places") count = Math.max(placesTotal, items.length);
    else if (g.kind === "businesses") count = Math.max(businessesTotal, items.length);
    total += count;
    const take = items.slice(0, Math.max(0, room));
    room -= take.length;
    if (take.length) groups.push({ kind: g.kind, items: take });
  }
  return { groups, total };
}
