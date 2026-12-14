// The phase 1 editions (1999, 2002, 2003, 2005) before their discs are
// published, end to end: the real registry rows go through the real channel
// resolver with no latest.json on the host (404), become catalog rows, and
// feed the one disc-status holder every Atlas surface reads. From there the
// edition in effect, a trip's written edition (fail closed), the edition card,
// the timeline's ticks and Play must all treat them as not there (plan ruling
// 10, amended: the PR may merge before publishing).

import { afterAll, beforeAll, expect, test } from "bun:test";
import { bindVfsFolders } from "../../sdk/system/testing/internal/folders.ts";
import { unavailableReason } from "../../sdk/system/packages/internal/install.ts";
import { getPackage } from "../../sdk/system/packages/internal/registry.ts";
import { resolvePackageEntry } from "../../sdk/system/packages/internal/channel.ts";
import { publishedOf } from "../../sdk/system/packages/internal/status.ts";
import { ALL_EDITIONS, editionDescription } from "./catalog.ts";
import { createDiscStatuses, type CatalogRow } from "./disc-status.ts";
import { editionInEffect, shownEdition } from "./map-choice.ts";
import { discPlayable, playableYears, playYears } from "./play.ts";
import { editionCard } from "./timeline.ts";
import { mapEntries } from "./map-picker.ts";
import { encodeMap } from "./trip-file.ts";

// The app asks for its folders by name: bind the VFS's answers.
let releaseFolders = () => {};
beforeAll(() => {
  releaseFolders = bindVfsFolders();
});
afterAll(() => {
  releaseFolders();
});

const NEW = ["atlas-1999", "atlas-2002", "atlas-2003", "atlas-2005"];
/** What the host publishes today: a latest.json for the three old years. */
const LATEST: Record<string, { version: number; bytes: number }> = {
  "atlas-1992": { version: 5, bytes: 2_321_285_120 },
  "atlas-2000": { version: 3, bytes: 2_319_384_576 },
  "atlas-2006": { version: 3, bytes: 2_780_233_728 },
};

/** The host: latest.json for a published channel, 404 for the rest. */
const host = ((url: string): Promise<Response> => {
  const id = /packages\/([^/]+)\/latest\.json$/.exec(url)?.[1] ?? "";
  const live = LATEST[id];
  if (!live) return Promise.resolve(new Response("Not found", { status: 404 }));
  return Promise.resolve(
    Response.json({
      version: live.version,
      image: {
        url: `https://example.invalid/${id}.iso`,
        bytes: live.bytes,
        sha256: "ab".repeat(32),
      },
    }),
  );
}) as typeof fetch;

/** The package catalog as `packages()` builds it: each channel row resolved,
 *  then its state from the installed disc's recorded version (status.ts). */
async function catalog(installed: Record<string, number>): Promise<CatalogRow[]> {
  return Promise.all(
    ALL_EDITIONS.map(async (e) => {
      const entry = await resolvePackageEntry(e.id, {
        getPackage,
        fetchImpl: host,
        stat: () => Promise.resolve(null),
      });
      const rec = installed[e.id];
      const state = rec === undefined ? "missing" : rec === entry.version ? "current" : "stale";
      return {
        id: e.id,
        state,
        bytes: entry.bytes,
        published: publishedOf(state, entry),
        unavailableReason: null,
      };
    }),
  );
}

test("the owner-built Automap edition explains its provenance and skips the empty public channel", async () => {
  const spec = ALL_EDITIONS.find((e) => e.id === "atlas-1996");
  if (!spec) throw new Error("Automap edition missing from catalog");
  expect(editionDescription(spec)).toContain(
    "Local disc only. Map file dated August 1996. Survey date unknown. Streets and addresses in 50 states and DC.",
  );
  const entry = await resolvePackageEntry(spec.id, { getPackage, fetchImpl: host });
  expect(unavailableReason({ entry, optional: true, state: "missing", existing: null })).toBe(
    "Not published yet",
  );
  const published = (id: string) =>
    id === "atlas-1995" || (id === spec.id && publishedOf("missing", entry) === true);
  expect(editionInEffect({ map: "year", year: 1996 }, published)).toBe("atlas-1995");
  expect(shownEdition({ map: "year", year: 1996 }, (id) => id === "atlas-1995", published)).toBe(
    "atlas-1995",
  );
});

test("unpublished phase 1 editions never take effect, are never written, and never play", async () => {
  // 1992, 2000 and 2006 installed at their live versions.
  const rows = await catalog({ "atlas-1992": 5, "atlas-2000": 3, "atlas-2006": 3 });
  for (const id of NEW)
    expect(rows.find((r) => r.id === id)).toMatchObject({ state: "missing", bytes: 0 });
  // The resolver says so outright (Settings ▸ Packages reads it).
  for (const id of NEW)
    expect((await resolvePackageEntry(id, { getPackage, fetchImpl: host })).unpublished).toBe(true);

  let release: () => void = () => {};
  const gate = new Promise<void>((r) => {
    release = r;
  });
  const discs = createDiscStatuses({
    ids: ALL_EDITIONS.map((e) => e.id),
    list: async () => {
      await gate;
      return rows;
    },
  });

  // Before the catalog answers, a trip written at 2003 records no disc edition.
  expect(encodeMap({ map: "year", year: 2003 }, discs.publishedForWrite).edition).toBe("base");
  release();
  await discs.loaded;

  for (const id of NEW) {
    expect(discs.published(id)).toBe(false);
    expect(discs.publishedForWrite(id)).toBe(false);
  }
  // The edition in effect at 2003 is 2000, and the map shows it.
  const at2003 = { map: "year", year: 2003 } as const;
  expect(editionInEffect(at2003, discs.published)).toBe("atlas-2000");
  expect(shownEdition(at2003, (id) => discs.current(id), discs.published)).toBe("atlas-2000");
  // A trip written at 2003 records the 2000 Edition.
  expect(encodeMap(at2003, discs.publishedForWrite)).toEqual({
    map: "year",
    year: 2003,
    edition: "atlas-2000",
    mapEdition: "atlas-2000",
  });
  // 2005 is in effect from 2005 on only once published: 2005 shows 2000 too.
  expect(editionInEffect({ map: "year", year: 2005 }, discs.published)).toBe("atlas-2000");

  // The card for each new year's slot says it is not published, offers no
  // Install for it, and describes the edition that is shown instead.
  for (const year of [1999, 2002, 2003, 2005]) {
    const card = editionCard({ map: "year", year }, (id) => discs.status(id));
    const before = year === 1999 ? "1992" : "2000";
    expect(card).toMatchObject({
      heading: `${before} Edition — TIGER/Line ${before} (Census)`,
      cursor: `${String(year)} Edition — not published yet; showing the ${before} Edition`,
      size: "Installed",
      action: null,
    });
  }
  // 2005 keeps the First Edition's reason as its note even while unpublished.
  expect(editionCard({ map: "year", year: 2005 }, (id) => discs.status(id)).note).toBe(
    "Atlas carries the 2005 Second Edition; the 2005 First Edition is not built as a separate disc.",
  );

  // The Map drop-down: the new years are dim with nothing to install (not
  // published), the installed ones are not dim.
  const entries = mapEntries({ map: "year", year: 1992 }, (id) => discs.status(id)).filter(
    (r) => "value" in r,
  );
  const row = (y: number) => entries.find((r) => "value" in r && r.value === `y:${String(y)}`);
  for (const y of [1999, 2002, 2003, 2005]) {
    expect(row(y)).toMatchObject({ muted: true });
    expect(row(y)).not.toHaveProperty("trailingIcon");
  }
  for (const y of [1992, 2000, 2006]) expect(row(y)).not.toHaveProperty("muted");

  // Play steps only the published, installed years.
  const playable = discPlayable(discs);
  expect(playableYears(playable, "streets")).toEqual([1992, 2000, 2006]);
  expect(playYears(playable, "streets", 1992)).toEqual([2000, 2006]);
});

test("published but not installed before it: the card is that edition's, with its Install", async () => {
  // Today's host on a fresh desktop: 1992, 2000 and 2006 are published,
  // nothing is installed. The 2002 slot shows the 2000 Edition's card, and
  // its Install is for the 2000 Edition (the edition in effect); the 2002
  // row itself offers nothing, and the map has no roads.
  const rows = await catalog({});
  const discs = createDiscStatuses({
    ids: ALL_EDITIONS.map((e) => e.id),
    list: () => Promise.resolve(rows),
  });
  await discs.loaded;
  expect(editionCard({ map: "year", year: 2002 }, (id) => discs.status(id))).toEqual({
    heading: "2000 Edition — TIGER/Line 2000 (Census)",
    cursor: "2002 Edition — not published yet; showing the 2000 Edition",
    supports: "Streets, addresses and directions",
    size: "2.3 GB",
    action: "Install",
    unavailable: null,
    note: null,
    onMap: null,
    overlays: null,
  });
  expect(
    shownEdition({ map: "year", year: 2002 }, (id) => discs.current(id), discs.published),
  ).toBe("none");
  // A disc for an unpublished row that is already here counts as published.
  const sideloaded = await catalog({ "atlas-2002": 1 });
  const withDisc = createDiscStatuses({
    ids: ALL_EDITIONS.map((e) => e.id),
    list: () => Promise.resolve(sideloaded),
  });
  await withDisc.loaded;
  expect(withDisc.status("atlas-2002")).toMatchObject({ state: "current", bytes: 0 });
  expect(withDisc.published("atlas-2002")).toBe(true);
  expect(editionInEffect({ map: "year", year: 2003 }, withDisc.published)).toBe("atlas-2002");
  expect(playableYears(discPlayable(withDisc), "streets")).toEqual([2002]);
});

/** Every row resolved against one host, nothing installed. */
async function missingRows(fetchImpl: typeof fetch): Promise<CatalogRow[]> {
  return Promise.all(
    ALL_EDITIONS.map(async (e): Promise<CatalogRow> => {
      const entry = await resolvePackageEntry(e.id, { getPackage, fetchImpl });
      return {
        id: e.id,
        state: "missing",
        bytes: entry.bytes,
        published: publishedOf("missing", entry),
        unavailableReason: null,
      };
    }),
  );
}

test("nothing published and nothing installed: the slot reads Not published yet, no Install", async () => {
  const empty = (() => Promise.resolve(new Response("Not found", { status: 404 }))) as typeof fetch;
  const rows = await missingRows(empty);
  const discs = createDiscStatuses({
    ids: ALL_EDITIONS.map((e) => e.id),
    list: () => Promise.resolve(rows),
  });
  await discs.loaded;
  const card = editionCard({ map: "year", year: 2002 }, (id) => discs.status(id));
  expect(card).toMatchObject({
    heading: "No road map before 1980",
    cursor: "2002 Edition — not published yet",
    unavailable: "Not published yet",
    action: null,
  });
  expect(shownEdition({ map: "year", year: 2002 }, () => false, discs.published)).toBe("none");
});

test("offline with nothing installed: nothing takes effect, nothing written, no Install", async () => {
  const offline = (() => Promise.reject(new TypeError("Failed to fetch"))) as typeof fetch;
  const rows = await missingRows(offline);
  for (const r of rows) expect(r.published).toBeNull();
  const discs = createDiscStatuses({
    ids: ALL_EDITIONS.map((e) => e.id),
    list: () => Promise.resolve(rows),
  });
  await discs.loaded;
  expect(editionInEffect({ map: "year", year: 2002 }, discs.published)).toBeNull();
  expect(editionCard({ map: "year", year: 2002 }, (id) => discs.status(id))).toMatchObject({
    heading: "No road map before 1980",
    cursor: "2002 Edition — can't reach the package host",
    action: null,
    unavailable: "Can't reach the package host",
  });
  expect(encodeMap({ map: "year", year: 2002 }, discs.publishedForWrite).edition).toBe("base");
});

test("today's host before the Worker deploy: the new years are skipped like unpublished ones", async () => {
  // latest.json for 1992/2000/2006; the others' 404 has no CORS, so the
  // browser sees a failed fetch.
  const corsless = ((url: string) =>
    /atlas-(1992|2000|2006)\//.test(url)
      ? host(url)
      : Promise.reject(new TypeError("Failed to fetch"))) as typeof fetch;
  const rows = await missingRows(corsless);
  const discs = createDiscStatuses({
    ids: ALL_EDITIONS.map((e) => e.id),
    list: () => Promise.resolve(rows),
  });
  await discs.loaded;
  for (const id of NEW) expect(discs.published(id)).toBe(false);
  expect(editionInEffect({ map: "year", year: 2002 }, discs.published)).toBe("atlas-2000");
  expect(editionCard({ map: "year", year: 2002 }, (id) => discs.status(id))).toMatchObject({
    heading: "2000 Edition — TIGER/Line 2000 (Census)",
    cursor: "2002 Edition — can't reach the package host; showing the 2000 Edition",
    action: "Install",
    unavailable: null,
  });
  expect(encodeMap({ map: "year", year: 2002 }, discs.publishedForWrite).edition).toBe(
    "atlas-2000",
  );
});
