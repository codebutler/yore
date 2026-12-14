import { expect, test } from "bun:test";
import { EDITIONS } from "./catalog.ts";
import { editionById } from "./editions.ts";
import { discPublished, discPublishedForWrite, type DiscStatus } from "./layers.ts";
import { editionInEffect } from "./map-choice.ts";
import { encodeMap } from "./trip-file.ts";
import { editionCard, historyDrawYear, RAIL_LAST_YEAR, supportsLine } from "./timeline.ts";

const missingAll = (): DiscStatus => ({ state: "missing", bytes: 4_800_000_000, published: true });

test("cards at the edges and holes", () => {
  expect(editionCard({ map: "year", year: 1790 }, missingAll)).toMatchObject({
    heading: "No road map before 1980",
    cursor: null,
    action: null,
    supports: null,
  });
  // 1990 is the first TIGER/Line edition; before 1990 the 1980 city maps are in effect.
  expect(editionCard({ map: "year", year: 1989 }, missingAll)).toMatchObject({
    heading: "1980 Edition — GBF/DIME 1980 (Census)",
    supports: "Streets, addresses, no directions",
    note: "Only the cores of 323 metropolitan areas were mapped in 1980; rural roads and small towns are missing. Addresses are found by ZIP code or by the area's name.",
    cursor: "1989 — no edition that year; showing the 1980 Edition",
    action: "Install",
  });
  expect(editionCard({ map: "year", year: 1990 }, missingAll)).toMatchObject({
    heading: "1990 Edition — TIGER/Line 1990 (Census)",
    cursor: null,
    supports: "Streets, addresses and directions",
    action: "Install",
  });
  expect(editionCard({ map: "year", year: 1993 }, missingAll)).toMatchObject({
    heading: "1992 Edition — TIGER/Line 1992 (Census)",
    cursor: "1993 — no edition that year; showing the 1992 Edition",
    supports: "Streets, addresses and directions",
    action: "Install",
    size: "4.8 GB",
    note: "Hawaii is drawn as filed and may sit a little off.",
  });
  // 2005 has its Second Edition; the First Edition's reason is the card's note.
  expect(editionCard({ map: "year", year: 2005 }, missingAll)).toMatchObject({
    heading: "2005 Edition — TIGER/Line 2005 Second Edition (Census)",
    cursor: null,
    note: "Atlas carries the 2005 Second Edition; the 2005 First Edition is not built as a separate disc.",
  });
  expect(editionCard({ map: "year", year: 2025 }, missingAll)).toMatchObject({
    heading: "2025 Edition — TIGER/Line Shapefiles 2025 (Census)",
    cursor: null,
  });
  expect(editionCard({ map: "year", year: 2026 }, missingAll)).toMatchObject({
    heading: "2026 Edition — TIGER/Line Shapefiles 2026 (Census)",
    cursor: null,
  });
  expect(editionCard({ map: "year", year: 2001 }, missingAll)).toMatchObject({
    heading: "2001 Edition — TIGER/Line 2001 (Census)",
    cursor: null,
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
      bytes: 41_000_000,
      published: true,
    })),
  ).toMatchObject({ heading: "Detailed — Natural Earth", size: "41 MB", action: "Install" });
});

test("the card names the older installed edition the map draws", () => {
  // 2001 selected, only the 1992 disc installed and current.
  const st = (id: string): DiscStatus =>
    id === "atlas-1992" ? { state: "current", bytes: 1, published: true } : missingAll();
  expect(editionCard({ map: "year", year: 2001 }, st)).toMatchObject({
    heading: "2001 Edition — TIGER/Line 2001 (Census)",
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
  expect(historyDrawYear(year, 1950)).toBe(1950);
  expect(historyDrawYear(year, 1950)).toBeGreaterThan(RAIL_LAST_YEAR);
  expect(historyDrawYear(year, null)).toBe(1900);
  expect(historyDrawYear({ map: "detailed", year: 1950 }, 1950)).toBeNull();
});

test("Georgia's edition card names its national source, release date and commercial terms", () => {
  const choice = { map: "year", year: 2008, region: "georgia" } as const;
  expect(editionCard(choice, missingAll).sourceNotice).toBe(
    "Global Map Georgia 1.0 · 2008-01-18 · Attribution required. Report commercial use to NAPR.",
  );
});

test("the two 2008 Global Map releases have distinct dates and national terms", () => {
  const card = editionCard({ map: "year", year: 2008, region: "azerbaijan" }, missingAll);
  expect(card.sourceNotice).toBe(
    "Global Map Azerbaijan 1.0 · 2008-10-20 · Attribution required. Report commercial use to the State Committee Land and Cartography.",
  );
});
