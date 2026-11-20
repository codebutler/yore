// apps/atlas/timeline.ts
// The Layers timeline's model: the axis (slot years and the piecewise scale
// the Slider takes), its marks, and the edition card under it. Pure and
// headless — the catalog, the map choice and plain disc statuses come in —
// so it runs under `bun test`. The panel (panels/layers.ts) only draws it.

import type { SliderMark, SliderSegment } from "../../sdk/gui/values.ts";
import { signal, type ReadSignal } from "../../sdk/std/signal.ts";
import { EDITIONS, MISSING_EDITIONS, type EditionSpec } from "./catalog.ts";
import { editionInEffect, shownEdition, type MapChoice } from "./map-choice.ts";
import { discPublished, formatBytes, type DiscStatus } from "./layers.ts";

/** The axis: 1790 to 2025, split at 1980. Before the split one linear piece
 *  takes PRE_SHARE of the track (plan ruling 3); after it, every slot gap
 *  takes an equal share. */
export const AXIS_MIN = 1790;
export const AXIS_SPLIT = 1980;
export const AXIS_MAX = 2025;
export const PRE_SHARE = 0.2;
/** The timeline's narrowest width on the Layers panel. The slider fills the
 *  panel's content — 274 px at the default 290 px column (8 px padding a
 *  side), 266 px once the slider's own 4 px margins are taken — and never
 *  goes below this, so the labels measured at it (1980 included,
 *  timeline.test.ts) always fit. */
export const LAYERS_TRACK_PX = 254;

/** The years labelled under the track (tone "none" marks): only those the
 *  Slider draws on the Layers track. At PRE_SHARE 0.20 there is room for one
 *  label before 1980, and 1990 is one slot after it; measured in the UI face
 *  (timeline.test.ts), 1850 and 1990 were always skipped and 1900 or 1950
 *  would make the first-drawn-wins rule drop 1980. */
export const LABEL_YEARS: readonly number[] = Object.freeze([1790, 1980, 2000, 2010, 2020]);

/** The slot years: the split, every edition or missing year at or after it,
 *  and the end of the axis — sorted and unique. A year with no slot (1993)
 *  lies inside its gap and stays reachable. */
export function timelineSlots(
  editions: readonly { year: number }[],
  missing: readonly { year: number }[],
): number[] {
  const years = new Set<number>([AXIS_SPLIT, AXIS_MAX]);
  for (const { year } of [...editions, ...missing])
    if (year >= AXIS_SPLIT && year <= AXIS_MAX) years.add(year);
  return [...years].sort((a, b) => a - b);
}

/** The Slider's piecewise scale over the slots: 1790–1980 at PRE_SHARE, then
 *  one equal share per gap between consecutive slots. */
export function timelineScale(slots: readonly number[]): SliderSegment[] {
  const gaps = Math.max(1, slots.length - 1);
  const share = (1 - PRE_SHARE) / gaps;
  const out: SliderSegment[] = [{ from: AXIS_MIN, to: AXIS_SPLIT, share: PRE_SHARE }];
  for (let i = 1; i < slots.length; i++) {
    const from = slots[i - 1];
    const to = slots[i];
    if (from !== undefined && to !== undefined) out.push({ from, to, share });
  }
  return out;
}

/** How wide one slot gap is on a track of `trackPx`. */
export function slotWidthPx(trackPx: number, slots: readonly number[]): number {
  return (trackPx * (1 - PRE_SHARE)) / Math.max(1, slots.length - 1);
}

/** The timeline's marks, ascending: each edition (solid when its disc is
 *  installed, current or stale, else hollow; a page stop), each missing year
 *  with no edition that year (hatched), and the labels (tone "none"). */
export function timelineMarks(installed: (id: string) => boolean): SliderMark[] {
  const editionYears = new Set(EDITIONS.map((e) => e.year));
  const marks: SliderMark[] = [
    ...EDITIONS.map(
      (e): SliderMark => ({
        value: e.year,
        tone: installed(e.id) ? "solid" : "hollow",
        pageStop: true,
      }),
    ),
    ...MISSING_EDITIONS.filter((m) => !editionYears.has(m.year)).map(
      (m): SliderMark => ({ value: m.year, tone: "hatched", pageStop: false }),
    ),
    ...LABEL_YEARS.map(
      (y): SliderMark => ({ value: y, tone: "none", label: String(y), pageStop: false }),
    ),
  ];
  // Stable: a tick and a label on one year keep tick-then-label order.
  return marks.sort((a, b) => a.value - b.value);
}

/** The card under the timeline: what the cursor's year means. */
export interface EditionCard {
  /** "2000 Edition — TIGER/Line 2000 (Census)", "No road map before 1992",
   *  "Built-in highways — Natural Earth" or "Detailed — Natural Earth". */
  heading: string;
  /** What the cursor's own year is when it is not the edition in effect's. */
  cursor: string | null;
  supports: string | null;
  size: string | null;
  action: "Install" | "Update" | null;
  unavailable: string | null;
  note: string | null;
  /** "On the map: the 2000 Edition." when an older installed edition is
   *  drawn in place of the edition in effect; else null. */
  onMap: string | null;
  /** What the History overlay shows for a year before the first edition (no
   *  road map there, but the overlay's layers draw); null from the first
   *  edition on. */
  overlays: string | null;
}

/** The last year of the railroad data (Atack): later years draw the 1916 lines. */
export const RAIL_LAST_YEAR = 1916;

/**
 * The year the History layers draw: Play's year first, else the cursor's
 * (a drag in progress), else the trip's; none off a year's map (Built-in and
 * Detailed are modern maps). The map and the railroad note both read this.
 */
export function historyDrawYear(
  choice: { map: string; year: number },
  playYear: number | null,
  liveYear: number | null,
): number | null {
  return choice.map === "year" ? (playYear ?? liveYear ?? choice.year) : null;
}

/** Said wherever a year past the railroad data is shown (the card, the legend). */
export const RAIL_AS_OF = `Railroads are shown as of ${String(RAIL_LAST_YEAR)}, the last year of the data.`;

/** The History overlay's line on the card for a year before the first edition. */
function overlaysLine(year: number, st: DiscStatus | null): string {
  const y = String(year);
  const installed = st !== null && (st.state === "current" || st.state === "stale");
  const head = installed
    ? `History shows railroads, canals, rivers, county lines and Interstates as they were in ${y}.`
    : `Install History in Overlays to see railroads, canals and county lines for ${y}.`;
  // The rail rule is about History's layers, so it is said only when they are.
  return installed && year > RAIL_LAST_YEAR ? `${head} ${RAIL_AS_OF}` : head;
}

/** What an edition's map can do, in one line. `directions` false means an
 *  installed disc built before routing data. */
export function supportsLine(e: EditionSpec, directions?: boolean): string {
  if (directions === false) return "Streets; directions use the built-in highways";
  if (e.detail === "major")
    return `Major roads only, ${e.routable ? "with directions" : "no directions"}`;
  const head = e.addresses ? "Streets, addresses" : "Streets";
  return `${head}${e.routable ? " and directions" : ", no directions"}`;
}

const NOT_PUBLISHED = "Not published yet";
const UNREACHABLE = "Can't reach the package host";
const BASE_SUPPORTS = "Highways and directions";

/** A disc's size or install state for the card. */
function sizeOf(st: DiscStatus | null): string | null {
  if (!st) return null;
  if (st.state === "missing")
    return st.published !== false && st.bytes > 0 ? formatBytes(st.bytes) : null;
  if (st.state === "current") return "Installed";
  if (st.state === "stale") return "Update available";
  return null;
}

/** The action a disc's state offers (an unpublished row offers none, nor
 *  does one whose host cannot be reached). */
function actionOf(st: DiscStatus | null): "Install" | "Update" | null {
  if (!st) return null;
  if (st.state === "missing") return st.published === true && st.bytes > 0 ? "Install" : null;
  if (st.state === "stale") return "Update";
  return null;
}

function unavailableOf(st: DiscStatus | null): string | null {
  if (!st) return null;
  if (st.state === "missing" && st.published === false) return NOT_PUBLISHED;
  if (st.state === "missing" && st.published === null) return UNREACHABLE;
  if (st.state === "unavailable") return st.unavailableReason || "Unavailable here";
  return null;
}

/**
 * The edition card for a choice. `status` is each disc's package status (null
 * while not known). A year's card describes the edition in effect — the
 * latest published edition at or before it (an unpublished one never takes
 * effect) — and its cursor line says what the year itself is when that is
 * something else: a missing edition, an unpublished one, or no edition.
 */
export function editionCard(c: MapChoice, status: (id: string) => DiscStatus | null): EditionCard {
  const published = (id: string): boolean => discPublished(status(id));
  if (c.map === "base")
    return {
      heading: "Built-in highways — Natural Earth",
      cursor: null,
      supports: BASE_SUPPORTS,
      size: "On disk",
      action: null,
      unavailable: null,
      note: null,
      onMap: null,
      overlays: null,
    };
  if (c.map === "detailed") {
    const st = status("atlas-data");
    return {
      heading: "Detailed — Natural Earth",
      cursor: null,
      supports: BASE_SUPPORTS,
      size: sizeOf(st),
      action: actionOf(st),
      unavailable: unavailableOf(st),
      note: null,
      onMap: null,
      overlays: null,
    };
  }

  const inEffectId = editionInEffect(c, published);
  const spec = inEffectId === null ? null : (EDITIONS.find((e) => e.id === inEffectId) ?? null);
  const exact = EDITIONS.find((e) => e.year === c.year) ?? null;
  const exactUnpublished = exact !== null && !published(exact.id);
  const missing = MISSING_EDITIONS.find((m) => m.year === c.year) ?? null;
  const showing = spec ? `; showing the ${spec.label}` : "";

  let cursor: string | null = null;
  // Why the year's own edition is skipped: its host says it is not
  // published, or the host could not be read (`discPublished`).
  const exactUnreachable = exactUnpublished && status(exact.id)?.published === null;
  if (exact && exactUnpublished)
    cursor = `${exact.label} — ${exactUnreachable ? "can't reach the package host" : "not published yet"}${showing}`;
  else if (!exact && missing) cursor = `${missing.label}. ${missing.reason}`;
  else if (!exact && spec) cursor = `${String(c.year)} — no edition that year${showing}`;

  if (!spec) {
    const first = EDITIONS.find((e) => published(e.id)) ?? EDITIONS[0];
    return {
      heading: first ? `No road map before ${String(first.year)}` : "No road map",
      cursor,
      supports: null,
      size: null,
      action: null,
      unavailable: exactUnpublished ? (exactUnreachable ? UNREACHABLE : NOT_PUBLISHED) : null,
      note: exact && missing ? missing.reason : null,
      onMap: null,
      overlays: first && c.year < first.year ? overlaysLine(c.year, status("atlas-history")) : null,
    };
  }

  const shown = shownEdition(c, (id) => status(id)?.state === "current", published);
  const shownSpec = shown === spec.id ? null : (EDITIONS.find((e) => e.id === shown) ?? null);
  const st = status(spec.id);
  const directions =
    st && (st.state === "current" || st.state === "stale") ? st.directions : undefined;
  return {
    heading: `${spec.label} — ${spec.source} (${spec.publisher})`,
    cursor,
    supports: supportsLine(spec, directions),
    size: sizeOf(st),
    action: actionOf(st),
    unavailable: unavailableOf(st),
    note: exact && missing ? missing.reason : spec.note,
    onMap: shownSpec ? `On the map: the ${shownSpec.label}.` : null,
    overlays: null,
  };
}

/** The timeline's cursor: what the year label and the card follow while the
 *  thumb moves, and the one edit a settle makes. */
export interface YearCursor {
  /** The thumb moved (live): the cursor follows, nothing is written. */
  input(year: number): void;
  /** The thumb settled: the cursor follows, and `{ map: "year", year }` is
   *  committed once, only when it differs from the last commit. */
  settle(year: number): void;
  /** The choice changed from outside (Undo, a peer, a trip opened): the
   *  cursor follows and the year is the new baseline, without a commit. */
  reset(year: number): void;
  /** The cursor's year. */
  readonly year: ReadSignal<number>;
}

export function createYearCursor(opts: {
  start: number;
  /** Writes the choice; false when it was refused (a read-only trip), so
   *  the same year can be settled again later. */
  commit(c: MapChoice): boolean;
}): YearCursor {
  const year = signal(opts.start);
  let committed = opts.start;
  return {
    input: (y) => {
      year.set(y);
    },
    settle: (y) => {
      year.set(y);
      if (y === committed) return;
      if (opts.commit({ map: "year", year: y })) committed = y;
    },
    reset: (y) => {
      committed = y;
      year.set(y);
    },
    year,
  };
}
