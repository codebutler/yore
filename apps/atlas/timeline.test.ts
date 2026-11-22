import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../vendor/canvaskit/canvaskit.cjs";
import { SkiaText } from "../../sdk/platform/renderer/skia-text.ts";
import {
  placeSliderLabels,
  sliderMarkGeometry,
  sliderScaleProblem,
} from "../../sdk/platform/renderer/slider-scale.ts";
import { sliderIntrinsicSize } from "../../sdk/platform/renderer/slider-defaults.ts";
import { EDITIONS, MISSING_EDITIONS } from "./catalog.ts";
import { editionById } from "./editions.ts";
import { discPublished, discPublishedForWrite, type DiscStatus } from "./layers.ts";
import { editionInEffect, type MapChoice } from "./map-choice.ts";
import { encodeMap } from "./trip-file.ts";
import {
  AXIS_MAX,
  AXIS_MIN,
  LABEL_YEARS,
  createYearCursor,
  LAYERS_TRACK_PX,
  editionCard,
  historyDrawYear,
  RAIL_LAST_YEAR,
  slotWidthPx,
  supportsLine,
  timelineMarks,
  timelineScale,
  timelineSlots,
} from "./timeline.ts";

const range = (from: number, to: number): number[] =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i);

const PLANNED = [
  1980,
  1992,
  1995,
  1997,
  1998,
  1999,
  2000,
  2002,
  2003,
  2004,
  2005,
  2006,
  ...range(2007, 2025),
];
const PLANNED_SLOTS = timelineSlots(
  PLANNED.map((year) => ({ year })),
  [{ year: 1990 }, { year: 1994 }],
);

test("the full catalog's slots and a scale that starts at 1790 and ends at 2025", () => {
  // Every shapefile year 2007–2025 is a catalog edition, so the catalog's
  // slots are the planned ones.
  expect(timelineSlots(EDITIONS, MISSING_EDITIONS)).toEqual(PLANNED_SLOTS);
  const s = timelineScale(timelineSlots(EDITIONS, MISSING_EDITIONS));
  expect(s[0]).toEqual({ from: 1790, to: 1980, share: 0.2 });
  expect(s.at(-1)?.to).toBe(2025);
  expect(s).toHaveLength(PLANNED_SLOTS.length);
});

test("the toolkit accepts both scales", () => {
  for (const slots of [timelineSlots(EDITIONS, MISSING_EDITIONS), PLANNED_SLOTS])
    expect(sliderScaleProblem(timelineScale(slots), AXIS_MIN, AXIS_MAX)).toBeNull();
});

test("the full planned catalog keeps every slot at least 6 px on the Layers track", () => {
  expect(PLANNED_SLOTS).toHaveLength(33);
  expect(slotWidthPx(LAYERS_TRACK_PX, PLANNED_SLOTS)).toBeGreaterThanOrEqual(6);
});

const missingAll = (): DiscStatus => ({ state: "missing", bytes: 4_800_000_000, published: true });

test("cards at the edges and holes", () => {
  expect(editionCard({ map: "year", year: 1790 }, missingAll)).toMatchObject({
    heading: "No road map before 1980",
    cursor: null,
    action: null,
    supports: null,
  });
  // Before 1992 the 1980 city maps are the edition in effect.
  expect(editionCard({ map: "year", year: 1990 }, missingAll)).toMatchObject({
    heading: "1980 Edition — GBF/DIME 1980 (Census)",
    supports: "Streets, addresses, no directions",
    note: "Only the cores of 323 metropolitan areas were mapped in 1980; rural roads and small towns are missing. Addresses are found by ZIP code or by the area's name.",
    cursor:
      "1990. The first TIGER/Line files. A complete copy survives only in a research archive that needs an account; Atlas does not use logins.",
    action: "Install",
  });
  expect(editionCard({ map: "year", year: 1993 }, missingAll)).toMatchObject({
    heading: "1992 Edition — TIGER/Line 1992 (Census)",
    cursor: "1993 — no edition that year; showing the 1992 Edition",
    supports: "Streets, addresses and directions",
    action: "Install",
    size: "4.5 GB",
    note: "Hawaii is drawn as filed and may sit a little off.",
  });
  // 2005 has its Second Edition; the First Edition's reason is the card's note.
  expect(editionCard({ map: "year", year: 2005 }, missingAll)).toMatchObject({
    heading: "2005 Edition — TIGER/Line 2005 Second Edition (Census)",
    cursor: null,
    note: "The 2005 First Edition survives only in a research archive that needs an account.",
  });
  expect(editionCard({ map: "year", year: 2025 }, missingAll)).toMatchObject({
    heading: "2025 Edition — TIGER/Line Shapefiles 2025 (Census)",
    cursor: null,
  });
  expect(editionCard({ map: "year", year: 2001 }, missingAll)).toMatchObject({
    heading: "2000 Edition — TIGER/Line 2000 (Census)",
    cursor: "2001 — no edition that year; showing the 2000 Edition",
  });
  expect(editionCard({ map: "year", year: 2000 }, missingAll)).toMatchObject({
    heading: "2000 Edition — TIGER/Line 2000 (Census)",
    cursor: null,
    note: null,
  });
  // 1999's archive gap is its card's note.
  expect(editionCard({ map: "year", year: 1999 }, missingAll)).toMatchObject({
    heading: "1999 Edition — TIGER/Line 1999 (Census)",
    cursor: null,
    note: "Western Nebraska (25 counties) is missing from every surviving copy of this release.",
  });
});

test("nothing published: no edition takes effect and the card says so", () => {
  const card = editionCard({ map: "year", year: 2006 }, () => ({
    state: "missing",
    bytes: 0,
    published: false,
  }));
  expect(card).toMatchObject({
    heading: "No road map before 1980",
    cursor: "2006 Edition — not published yet",
    action: null,
    unavailable: "Not published yet",
    size: null,
  });
});

/** Every edition after 2000 is unpublished. */
const after2000Unpublished = (id: string): DiscStatus =>
  (editionById(id)?.year ?? 0) > 2000
    ? { state: "missing", bytes: 0, published: false }
    : missingAll();

test("unpublished editions never take effect: their years show the one before", () => {
  expect(editionCard({ map: "year", year: 2006 }, after2000Unpublished)).toMatchObject({
    heading: "2000 Edition — TIGER/Line 2000 (Census)",
    cursor: "2006 Edition — not published yet; showing the 2000 Edition",
    action: "Install",
    unavailable: null,
  });
  const published = (id: string) => discPublished(after2000Unpublished(id));
  expect(editionInEffect({ map: "year", year: 2010 }, published)).toBe("atlas-2000");
  expect(encodeMap({ map: "year", year: 2006 }, published)).toEqual({
    map: "year",
    year: 2006,
    edition: "atlas-2000",
    mapEdition: "atlas-2000",
  });
});

test("the published lookup: published or installed takes effect; unknown catalog counts", () => {
  // The catalog not read yet: nothing changes while it is.
  expect(discPublished(null)).toBe(true);
  // Published: shown, whatever its size.
  expect(discPublished({ state: "missing", bytes: 10, published: true })).toBe(true);
  expect(discPublished({ state: "missing", bytes: 0, published: true })).toBe(true);
  expect(discPublished({ state: "unavailable", bytes: 0, published: true })).toBe(true);
  // Unpublished: skipped, whatever its size.
  expect(discPublished({ state: "missing", bytes: 0, published: false })).toBe(false);
  expect(discPublished({ state: "missing", bytes: 10, published: false })).toBe(false);
  // The host could not be read and nothing is installed: skipped.
  expect(discPublished({ state: "missing", bytes: 0, published: null })).toBe(false);
  // Installed (any version) takes effect even when the host cannot be read.
  expect(discPublished({ state: "current", bytes: 0, published: null })).toBe(true);
  expect(discPublished({ state: "stale", bytes: 0, published: null })).toBe(true);
  // Writes: only a known yes.
  expect(discPublishedForWrite({ state: "missing", bytes: 0, published: null })).toBe(false);
  expect(discPublishedForWrite(null)).toBe(false);
  expect(discPublishedForWrite({ state: "current", bytes: 0, published: true })).toBe(true);
});

test("a host that cannot be reached: the year is skipped and its line says why", () => {
  // 1999 published, 2000 unreachable and not installed.
  const st = (id: string): DiscStatus =>
    id === "atlas-2000" ? { state: "missing", bytes: 0, published: null } : missingAll();
  expect(editionCard({ map: "year", year: 2000 }, st)).toMatchObject({
    heading: "1999 Edition — TIGER/Line 1999 (Census)",
    cursor: "2000 Edition — can't reach the package host; showing the 1999 Edition",
    action: "Install",
    unavailable: null,
  });
  // Installed, the unreachable year is its own edition.
  const installed = (id: string): DiscStatus =>
    id === "atlas-2000" ? { state: "current", bytes: 1, published: null } : missingAll();
  expect(editionCard({ map: "year", year: 2000 }, installed)).toMatchObject({
    heading: "2000 Edition — TIGER/Line 2000 (Census)",
    cursor: null,
    size: "Installed",
  });
  // Nothing reachable at all: no edition, and the card says why.
  const none = (): DiscStatus => ({ state: "missing", bytes: 0, published: null });
  expect(editionCard({ map: "year", year: 2000 }, none)).toMatchObject({
    heading: "No road map before 1980",
    cursor: "2000 Edition — can't reach the package host",
    action: null,
    unavailable: "Can't reach the package host",
  });
});

test("installed, stale, unavailable and unknown discs", () => {
  const card = (st: DiscStatus | null) => editionCard({ map: "year", year: 2000 }, () => st);
  expect(card({ state: "current", bytes: 1, published: true })).toMatchObject({
    size: "Installed",
    action: null,
  });
  expect(card({ state: "stale", bytes: 1, published: true })).toMatchObject({
    size: "Update available",
    action: "Update",
  });
  expect(card({ state: "current", bytes: 1, published: true, directions: false }).supports).toBe(
    "Streets; directions use the built-in highways",
  );
  expect(
    card({
      state: "unavailable",
      bytes: 1,
      published: true,
      unavailableReason: "Needs more storage.",
    }),
  ).toMatchObject({ action: null, unavailable: "Needs more storage." });
  expect(card(null)).toMatchObject({ size: null, action: null, unavailable: null });
});

test("base and Detailed cards", () => {
  expect(editionCard({ map: "base", year: 1993 }, missingAll)).toEqual({
    heading: "Built-in highways — Natural Earth",
    cursor: null,
    supports: "Highways and directions",
    size: "On disk",
    action: null,
    unavailable: null,
    note: null,
    onMap: null,
    overlays: null,
  });
  expect(
    editionCard({ map: "detailed", year: 1993 }, () => ({
      state: "missing",
      bytes: 41 * 2 ** 20,
      published: true,
    })),
  ).toMatchObject({ heading: "Detailed — Natural Earth", size: "41 MB", action: "Install" });
});

test("the card names the older installed edition the map draws", () => {
  // 2001 selected (the 2000 Edition), only the 1992 disc installed and current.
  const st = (id: string): DiscStatus =>
    id === "atlas-1992" ? { state: "current", bytes: 1, published: true } : missingAll();
  expect(editionCard({ map: "year", year: 2001 }, st)).toMatchObject({
    heading: "2000 Edition — TIGER/Line 2000 (Census)",
    action: "Install",
    onMap: "On the map: the 1992 Edition.",
  });
  // The edition in effect is itself drawn: no line.
  expect(editionCard({ map: "year", year: 1993 }, st).onMap).toBeNull();
  // Nothing installed: the map is road-less, the card's Install says enough.
  expect(editionCard({ map: "year", year: 2010 }, missingAll).onMap).toBeNull();
  // A stale disc is not drawn (it would open Setup), so it is not named.
  const stale = (id: string): DiscStatus =>
    id === "atlas-1992" ? { state: "stale", bytes: 1, published: true } : missingAll();
  expect(editionCard({ map: "year", year: 2010 }, stale).onMap).toBeNull();
});

test("supports lines", () => {
  const e = EDITIONS.find((x) => x.id === "atlas-1992");
  if (!e) throw new Error("no edition");
  expect(supportsLine(e)).toBe("Streets, addresses and directions");
  expect(supportsLine({ ...e, detail: "major", addresses: false })).toBe(
    "Major roads only, with directions",
  );
  expect(supportsLine({ ...e, routable: false })).toBe("Streets, addresses, no directions");
  expect(supportsLine(e, false)).toBe("Streets; directions use the built-in highways");
});

test("marks: installed solid, not installed hollow, gaps hatched, labels none", () => {
  const marks = timelineMarks((id) => id === "atlas-1992");
  expect(marks.filter((m) => m.tone !== "none")).toEqual([
    { value: 1980, tone: "hollow", pageStop: true },
    { value: 1990, tone: "hatched", pageStop: false },
    { value: 1992, tone: "solid", pageStop: true },
    { value: 1994, tone: "hatched", pageStop: false },
    { value: 1995, tone: "hollow", pageStop: true },
    { value: 1997, tone: "hollow", pageStop: true },
    { value: 1998, tone: "hollow", pageStop: true },
    { value: 1999, tone: "hollow", pageStop: true },
    { value: 2000, tone: "hollow", pageStop: true },
    { value: 2002, tone: "hollow", pageStop: true },
    { value: 2003, tone: "hollow", pageStop: true },
    // The NHPN years are ticks: their missing TIGER copy is the card's note, not a hatch.
    { value: 2004, tone: "hollow", pageStop: true },
    // 2005's Second Edition is a tick; its missing First Edition adds no hatch.
    { value: 2005, tone: "hollow", pageStop: true },
    { value: 2006, tone: "hollow", pageStop: true },
    ...range(2007, 2025).map((value) => ({ value, tone: "hollow", pageStop: true })),
  ]);
  expect(marks.filter((m) => m.tone === "none")).toEqual(
    LABEL_YEARS.map((y) => ({ value: y, tone: "none", label: String(y), pageStop: false })),
  );
  const values = marks.map((m) => m.value);
  expect(values).toEqual(values.slice().sort((a, b) => a - b));
});

// The labels the Slider actually draws on the Layers track, measured in the UI
// face (VT323, 11 px) by the Skia text engine.
const kit = await init({
  locateFile: (name: string) =>
    fileURLToPath(new URL(`../../vendor/canvaskit/${name}`, import.meta.url)),
});
const face = new Uint8Array(readFileSync(new URL("../../fonts/gf-22.woff2", import.meta.url)))
  .buffer;

function drawnLabels(slots: readonly number[], width = LAYERS_TRACK_PX): string[] {
  const text = new SkiaText(kit, { ui: face });
  try {
    const marks = timelineMarks(() => false);
    const height = sliderIntrinsicSize("horizontal", marks).height;
    const rect = {
      left: 0,
      top: 0,
      width,
      height,
      right: width,
      bottom: height,
    };
    const placed = sliderMarkGeometry(
      rect,
      { min: AXIS_MIN, max: AXIS_MAX },
      timelineScale(slots),
      marks,
      "horizontal",
    );
    return placeSliderLabels(
      rect,
      placed,
      "horizontal",
      (s) =>
        text.measure(s, { family: "ui", size: 11, lineHeight: { unit: "px", value: 14 } }).width,
    ).map((l) => l.text);
  } finally {
    text.dispose();
  }
}

test("1980 is drawn on the Layers track (the full catalog)", () => {
  // The full catalog spreads 2010 and 2020 apart, so both are drawn.
  expect(drawnLabels(timelineSlots(EDITIONS, MISSING_EDITIONS))).toEqual([
    "1790",
    "1980",
    "2000",
    "2010",
    "2020",
  ]);
});

test("at the default column's real width (266 px) 1980 is still drawn", () => {
  // The panel's content is 274 px; the slider's own 4 px margins leave 266.
  for (const slots of [timelineSlots(EDITIONS, MISSING_EDITIONS), PLANNED_SLOTS])
    expect(drawnLabels(slots, 266)).toContain("1980");
});

test("a settle commits one labelled edit; input does not", () => {
  const commits: MapChoice[] = [];
  const cursor = createYearCursor({
    start: 1992,
    commit: (c) => {
      commits.push(c);
      return true;
    },
  });
  cursor.input(1993);
  cursor.input(1994);
  cursor.input(2000);
  expect(cursor.year.get()).toBe(2000);
  expect(commits).toEqual([]);
  cursor.settle(2000);
  expect(commits).toEqual([{ map: "year", year: 2000 }]);
  // A second settle on the same year writes nothing.
  cursor.settle(2000);
  expect(commits).toHaveLength(1);
});

test("a cursor reset from outside (Undo, a peer) is the new baseline", () => {
  const commits: MapChoice[] = [];
  const cursor = createYearCursor({
    start: 1992,
    commit: (c) => {
      commits.push(c);
      return true;
    },
  });
  cursor.settle(1993);
  // Undo puts the trip back on 1992: the cursor follows, and settling on
  // 1993 again is a new edit.
  cursor.reset(1992);
  expect(cursor.year.get()).toBe(1992);
  cursor.settle(1993);
  expect(commits).toEqual([
    { map: "year", year: 1993 },
    { map: "year", year: 1993 },
  ]);
  // Settling back where the cursor was reset to writes nothing.
  cursor.reset(1993);
  cursor.input(2000);
  cursor.settle(1993);
  expect(commits).toHaveLength(2);
  expect(cursor.year.get()).toBe(1993);
});

test("a refused settle leaves the year uncommitted, so it can be settled again", () => {
  const commits: MapChoice[] = [];
  let editable = false;
  const cursor = createYearCursor({
    start: 1992,
    commit: (c) => {
      if (!editable) return false;
      commits.push(c);
      return true;
    },
  });
  cursor.settle(2000);
  expect(commits).toEqual([]);
  editable = true;
  cursor.settle(2000);
  expect(commits).toEqual([{ map: "year", year: 2000 }]);
});

test("before the first edition the card says what History shows for the year", () => {
  const history =
    (state: DiscStatus["state"]) =>
    (id: string): DiscStatus | null =>
      id === "atlas-history" ? { state, bytes: 1, published: true } : missingAll();
  expect(editionCard({ map: "year", year: 1850 }, history("current")).overlays).toBe(
    "History shows railroads, canals, rivers, county lines and Interstates as they were in 1850.",
  );
  expect(editionCard({ map: "year", year: 1850 }, history("missing")).overlays).toBe(
    "Install History in Overlays to see railroads, canals and county lines for 1850.",
  );
  // From the first edition on there is a road map: no line.
  expect(editionCard({ map: "year", year: 1992 }, history("current")).overlays).toBeNull();
  expect(editionCard({ map: "year", year: 2010 }, history("current")).overlays).toBeNull();
  expect(editionCard({ map: "base", year: 1850 }, history("current")).overlays).toBeNull();
});

test("past the railroad data the card says railroads are shown as of 1916", () => {
  const current = (id: string): DiscStatus | null =>
    id === "atlas-history" ? { state: "current", bytes: 1, published: true } : missingAll();
  const rail = "Railroads are shown as of 1916, the last year of the data.";
  expect(editionCard({ map: "year", year: 1916 }, current).overlays).not.toContain(rail);
  for (const year of [1917, 1930, 1979])
    expect(editionCard({ map: "year", year }, current).overlays).toEndWith(rail);
  // History not installed: its layers are not there, so no rail sentence.
  for (const state of ["missing", "unavailable"])
    expect(
      editionCard({ map: "year", year: 1930 }, (id) =>
        id === "atlas-history"
          ? ({ state, bytes: 1, published: true } as DiscStatus)
          : missingAll(),
      ).overlays,
    ).not.toContain("1916");
  expect(editionCard({ map: "year", year: 1930 }, () => missingAll()).overlays).not.toContain(
    "1916",
  );
});

test("the History layers and the 1916 railroad note draw the same year, Play's first", () => {
  const year = { map: "year", year: 1900 };
  // Play from a pre-1917 trip year through the later editions: the map is
  // at 1950 and the note (year > RAIL_LAST_YEAR) must show with it.
  expect(historyDrawYear(year, 1950, null)).toBe(1950);
  expect(historyDrawYear(year, 1950, 1910)).toBe(1950);
  expect(historyDrawYear(year, 1950, null)).toBeGreaterThan(RAIL_LAST_YEAR);
  expect(historyDrawYear(year, null, 1920)).toBe(1920);
  expect(historyDrawYear(year, null, null)).toBe(1900);
  expect(historyDrawYear({ map: "detailed", year: 1950 }, 1950, 1950)).toBeNull();
});
