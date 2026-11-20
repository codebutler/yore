// Find panel's pure half: flattens a search result into list rows (a header
// row per group, then its hits), and moves the selection over them, skipping
// headers. Headless (bun-tested); panels/find.ts is the view.
//
// A street address's answer (address-search.ts) arrives later, from the
// routing worker: its hits are the Addresses group, listed first (an
// address-shaped query means the address), and an answer with nothing to
// list is one dim, unselectable row saying why.

import { addressNote, type AddressAnswer } from "./address-answer.ts";
import { atIndex } from "./must.ts";
import type { Hit, HitKind, SearchResult } from "./search-index.ts";

export interface FindRow {
  /** The hit's id, or `hdr:<kind>` for a section header. */
  id: string;
  label: string;
  detail: string;
  marks: number[];
  header: boolean;
  hit: Hit | null;
}

export const GROUP_TITLES: Readonly<Record<HitKind, string>> = {
  cities: "Cities",
  highways: "Highways",
  former: "Former places",
  addresses: "Addresses",
  pins: "Pins",
  coordinates: "Coordinates",
};

/** The id of the dim row an address answer with nothing to list shows. */
export const ADDRESS_NOTE_ID = "note:addresses";

/** The groups with the address answer placed first (after a typed
 *  coordinate): its hits as the Addresses group, or its note as one dim row. */
export function findRows(result: SearchResult, address?: AddressAnswer | null): FindRow[] {
  const rows: FindRow[] = [];
  const groups = result.groups.slice();
  const at = groups[0]?.kind === "coordinates" ? 1 : 0;
  if (address?.kind === "hits" && address.hits.length)
    groups.splice(at, 0, { kind: "addresses", items: address.hits });
  const note = address ? addressNote(address) : null;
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
      });
  });
  if (note && groups.length <= at)
    rows.push({ id: ADDRESS_NOTE_ID, label: note, detail: "", marks: [], header: true, hit: null });
  return rows;
}

/** Matches in the list: the search's and the address answer's hits. */
export function findTotal(result: SearchResult, address?: AddressAnswer | null): number {
  return result.total + (address?.kind === "hits" ? address.hits.length : 0);
}

/** The first selectable row's id, or null. */
export function firstHit(rows: readonly FindRow[]): string | null {
  return rows.find((r) => !r.header)?.id ?? null;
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
  const row = rows.find((r) => !r.header && r.id === selected) ?? rows.find((r) => !r.header);
  return row?.hit ?? null;
}

export function countLine(total: number): string {
  if (total === 0) return "No matches";
  return `${String(total)} ${total === 1 ? "match" : "matches"} · Enter goes to the first`;
}
