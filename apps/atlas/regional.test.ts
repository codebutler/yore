import { manifest } from "./manifest.ts";
import { yearMaps, editionRoutes, hasStreetFiles } from "./editions.ts";
import { expect, test } from "bun:test";
import { hitAnnotation } from "./annotations.ts";
import { readStreetNames } from "./dataset-json.ts";
import { editionCard } from "./timeline.ts";
import { shownEdition } from "./map-choice.ts";
import { longitudeScale, lonLatOfWorld, worldX, worldY } from "./projection.ts";
import { DEFAULT_TRIP } from "./trip.ts";
import { decodeTrip, emptyTrip, encodeTrip } from "./trip-file.ts";

test("regional longitude scales round trip at any latitude and keep annotation hits in pixels", () => {
  for (const lat of [-90, -55, 0, 38, 52.37, 78, 90]) {
    const factor = longitudeScale(lat);
    expect(factor).toBeGreaterThan(0);
    expect(lonLatOfWorld(worldX(4.89, factor), worldY(lat), factor)[0]).toBeCloseTo(4.89, 10);
    expect(lonLatOfWorld(0, worldY(lat), factor)[1]).toBe(lat);
    const line = [
      {
        id: "road",
        n: 1,
        kind: "line" as const,
        points: [
          [4.89, lat],
          [4.89, lat + 0.001],
        ] as [number, number][],
      },
    ];
    expect(hitAnnotation(line, 4.89 + 5 / (1000 * factor), lat, 1000, undefined, factor)).toBe(
      "road",
    );
    expect(
      hitAnnotation(line, 4.89 + 7 / (1000 * factor), lat, 1000, undefined, factor),
    ).toBeNull();
  }
});

test("a saved Europe view reopens on its own 2005 map even when a US edition is installed", () => {
  const map = { map: "year" as const, year: 2005, region: "europe" as const };
  const trip = emptyTrip(DEFAULT_TRIP, map);
  const view = { cx: worldX(4.89), cy: worldY(52.37), scale: 900, parallel: 52.37 };
  trip.view = view;
  trip.views = [{ ...view, id: "ams", name: "Amsterdam" }];
  const saved = encodeTrip(trip, () => true);
  const reopened = decodeTrip(saved, { settings: DEFAULT_TRIP, map: { map: "base", year: 2025 } });
  expect(reopened.map).toEqual(map);
  expect(reopened.view).toEqual(view);
  expect(reopened.views).toEqual(trip.views);
  expect(
    shownEdition(
      map,
      (id) => id === "atlas-2005",
      () => true,
    ),
  ).toBe("none");
  expect(
    shownEdition(
      map,
      () => true,
      () => true,
    ),
  ).toBe("atlas-europe-2005");
});

test("a disc cannot move a street outside its reported extent", () => {
  expect(() =>
    readStreetNames([
      { name: "Damrak", district: "NL", lon: 4.8956, lat: 52.3758, extent: [-80, 30, -70, 40] },
    ]),
  ).toThrow();
});

test("world transport has its own year, name index and no directions", () => {
  const id = "atlas-world-1985";
  expect(yearMaps(1985, "world").map((e) => e.id)).toEqual([id]);
  expect(yearMaps(1985, "europe")).toEqual([]);
  expect(editionRoutes(id)).toBe(false);
  expect(hasStreetFiles(id)).toBe(false);
});

test("a saved Guadalajara trip and both installed 2004 maps keep independent selections", () => {
  const pilot = "atlas-mexico-2004";
  const national = "atlas-mexico-national-2004";
  const defaults = { settings: DEFAULT_TRIP, map: { map: "base" as const, year: 2025 } };
  const saved = {
    format: "yore.atlas.trip",
    version: 1,
    map: "year",
    year: 2004,
    region: "mexico",
    edition: pilot,
    mapEdition: pilot,
  };
  const reopened = decodeTrip(saved, defaults);
  expect(reopened.map).toEqual({ map: "year", year: 2004, region: "mexico" });
  const installed = (id: string) => id === pilot || id === national;
  expect(shownEdition(reopened.map, installed, installed)).toBe(pilot);
  expect(shownEdition({ ...reopened.map, region: "mexico-national" }, installed, installed)).toBe(
    national,
  );
  expect(
    shownEdition(
      reopened.map,
      (id) => id === pilot,
      (id) => id === pilot,
    ),
  ).toBe(pilot);
  expect(decodeTrip({ format: saved.format, edition: pilot }, defaults).map).toEqual(reopened.map);
  expect(yearMaps(2004, "mexico").map((e) => e.label)).toEqual(["Guadalajara 2004"]);
  expect(yearMaps(2004, "mexico-national").map((e) => e.label)).toEqual(["Mexico 2004"]);
});

test("national Setup and Layers both state the 1995 sheet coverage", () => {
  const choice = { map: "year" as const, region: "mexico-national" as const, year: 1995 };
  const notice = "110 available sheets (1991–1995), 109 with roads or tracks, 99 with streets";
  const card = editionCard(choice, () => null);
  expect(card.sourceNotice).toContain(notice);
  expect(card.note).toContain("1991 (1), 1994 (19), 1995 (90)");
  expect(
    manifest.packages.find((p) => p.id === "atlas-mexico-national-1995")?.description,
  ).toContain(notice);
  for (const year of [2005, 2006, 2007]) {
    expect(editionCard({ ...choice, year }, () => null).sourceNotice).toContain(
      "Urban census text omitted",
    );
  }
});
