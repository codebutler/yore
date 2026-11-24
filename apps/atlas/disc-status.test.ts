import { expect, test } from "bun:test";
import { createDiscStatuses, type CatalogRow } from "./disc-status.ts";
import { encodeMap } from "./trip-file.ts";

// An empty missing row is an unpublished one unless `published` says else.
const row = (
  id: string,
  state: string,
  bytes = 100,
  published: boolean | null = !(state === "missing" && bytes === 0),
): CatalogRow => ({
  id,
  state,
  bytes,
  published,
  unavailableReason: null,
});

const IDS = ["atlas-data", "atlas-1992", "atlas-2000", "atlas-2006"];

test("before the catalog is read: shown as published, written as unpublished", async () => {
  let resolve: (rows: readonly CatalogRow[]) => void = () => {};
  const discs = createDiscStatuses({
    ids: IDS,
    list: () =>
      new Promise((r) => {
        resolve = r;
      }),
  });
  expect(discs.statuses.get()).toBeNull();
  expect(discs.published("atlas-2006")).toBe(true);
  expect(discs.publishedForWrite("atlas-2006")).toBe(false);
  // A trip written now falls back to the built-in map's id, never a disc's.
  expect(encodeMap({ map: "year", year: 2006 }, discs.publishedForWrite).edition).toBe("base");
  resolve([
    row("atlas-1992", "current"),
    row("atlas-2000", "missing"),
    row("atlas-2006", "missing", 0),
  ]);
  await discs.loaded;
  expect(discs.current("atlas-1992")).toBe(true);
  expect(discs.current("atlas-2000")).toBe(false);
  expect(discs.published("atlas-2006")).toBe(false);
  expect(discs.publishedForWrite("atlas-2006")).toBe(false);
  expect(discs.publishedForWrite("atlas-2000")).toBe(true);
  expect(encodeMap({ map: "year", year: 2010 }, discs.publishedForWrite).edition).toBe(
    "atlas-2000",
  );
  expect(discs.status("atlas-2000")).toEqual({
    state: "missing",
    bytes: 100,
    published: true,
    unavailableReason: null,
  });
});

test("published comes from the catalog, never from the size", async () => {
  const discs = createDiscStatuses({
    ids: IDS,
    list: () =>
      Promise.resolve([
        // A published row whose size is not known yet: published.
        row("atlas-1992", "missing", 0, true),
        // Unpublished whatever its seed's size.
        row("atlas-2000", "missing", 100, false),
        // The host could not be read, nothing installed: skipped, never written.
        row("atlas-2006", "missing", 0, null),
      ]),
  });
  await discs.loaded;
  expect(discs.published("atlas-1992")).toBe(true);
  expect(discs.publishedForWrite("atlas-1992")).toBe(true);
  expect(discs.published("atlas-2000")).toBe(false);
  expect(discs.publishedForWrite("atlas-2000")).toBe(false);
  expect(discs.published("atlas-2006")).toBe(false);
  expect(discs.publishedForWrite("atlas-2006")).toBe(false);
  expect(encodeMap({ map: "year", year: 2010 }, discs.publishedForWrite).edition).toBe(
    "atlas-1992",
  );
});

test("a catalog that cannot be read: writes treat every disc as unpublished, warned once", async () => {
  const warnings: string[] = [];
  const discs = createDiscStatuses({
    ids: IDS,
    list: () => Promise.reject(new Error("offline")),
    warn: (m) => warnings.push(m),
  });
  await discs.loaded;
  await discs.refresh();
  expect(warnings).toEqual(["atlas: the package catalog could not be read"]);
  expect(discs.publishedForWrite("atlas-1992")).toBe(false);
  expect(encodeMap({ map: "year", year: 2006 }, discs.publishedForWrite).edition).toBe("base");
  // What is shown is unchanged: unknown counts as published.
  expect(discs.published("atlas-1992")).toBe(true);
});

test("a later failed read fails writes closed again", async () => {
  let fail = false;
  const discs = createDiscStatuses({
    ids: IDS,
    list: () =>
      fail ? Promise.reject(new Error("x")) : Promise.resolve([row("atlas-1992", "current")]),
    warn: () => {},
  });
  await discs.loaded;
  expect(discs.publishedForWrite("atlas-1992")).toBe(true);
  fail = true;
  await discs.refresh();
  expect(discs.publishedForWrite("atlas-1992")).toBe(false);
});

test("a current disc's meta says whether it has routing data; other ids are ignored", async () => {
  const discs = createDiscStatuses({
    ids: IDS,
    list: () => Promise.resolve([row("atlas-2000", "current"), row("omnia", "current")]),
    meta: () => Promise.resolve({ format: "street", routing: 1 }),
  });
  await discs.loaded;
  await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
  expect(discs.status("atlas-2000")?.directions).toBe(true);
  expect(discs.status("omnia")).toBeNull();
});

test("an installed TIGER disc in the retired pmtiles layout is stale, so Update is offered", async () => {
  // The catalog calls all three current (its host could not be read, so the
  // installed version stands); their meta says the layout is not street.
  const metas: Record<string, unknown> = {
    "atlas-1992": { format: "pmtiles", routing: 1, tiger: { year: 1992 } },
    "atlas-2000": { tiles: "/roads.pmtiles" }, // built before `format`
    "atlas-2006": { format: "street", routing: 1 },
    "atlas-data": { routing: 1 }, // Detailed has no format and is not TIGER
  };
  const discs = createDiscStatuses({
    ids: IDS,
    list: () => Promise.resolve(IDS.map((id) => row(id, "current"))),
    meta: (id) => Promise.resolve(metas[id]),
  });
  await discs.loaded;
  await new Promise((r) => setTimeout(r, 0));
  expect(discs.status("atlas-1992")?.state).toBe("stale");
  expect(discs.status("atlas-2000")?.state).toBe("stale");
  expect(discs.current("atlas-1992")).toBe(false);
  expect(discs.status("atlas-2006")?.state).toBe("current");
  expect(discs.status("atlas-2006")?.directions).toBe(true);
  expect(discs.status("atlas-data")?.state).toBe("current");
});

test("whenLoaded settles on the first answer, before the routing markers are read", async () => {
  let metaAsked = 0;
  const discs = createDiscStatuses({
    ids: IDS,
    list: () => Promise.resolve([row("atlas-2000", "current")]),
    meta: () => {
      metaAsked++;
      return new Promise(() => {}); // never answers
    },
  });
  await discs.whenLoaded(10_000);
  expect(discs.current("atlas-2000")).toBe(true);
  expect(metaAsked).toBe(1);
});

test("a catalog that never answers: whenLoaded gives way after its timeout, writes still closed", async () => {
  const discs = createDiscStatuses({ ids: IDS, list: () => new Promise(() => {}) });
  const t0 = Date.now();
  await discs.whenLoaded(30);
  expect(Date.now() - t0).toBeGreaterThanOrEqual(25);
  expect(discs.statuses.get()).toBeNull();
  expect(discs.publishedForWrite("atlas-2000")).toBe(false);
  expect(discs.published("atlas-2000")).toBe(true);
});

test("a holder made after an install reads the new status", async () => {
  // Each Atlas instance makes its own holder, which reads the catalog when
  // made: a relaunch after an install sees the disc (the relaunch used to
  // reuse the old instance when quitting a draft window looked refused).
  let catalog: readonly CatalogRow[] = [row("atlas-1992", "missing", 0)];
  const before = createDiscStatuses({ ids: IDS, list: () => Promise.resolve(catalog) });
  await before.loaded;
  expect(before.current("atlas-1992")).toBe(false);
  catalog = [row("atlas-1992", "current")];
  const after = createDiscStatuses({ ids: IDS, list: () => Promise.resolve(catalog) });
  await after.loaded;
  expect(after.current("atlas-1992")).toBe(true);
  expect(after.published("atlas-1992")).toBe(true);
});
