import { describe, expect, test } from "bun:test";
import type { CalloutView } from "../map-canvas.ts";
import { cardLines, omniaUrl } from "./place-card.ts";

const callout = (o: Partial<CalloutView> = {}): CalloutView => ({
  x: 10,
  y: 10,
  lon: -106.4453,
  lat: 39.1178,
  title: "Mount Elbert",
  detail: "Summit · CO · 14,433 ft · 39.1178° N 106.4453° W",
  target: { lon: -106.4453, lat: 39.1178 },
  ...o,
});

describe("place card", () => {
  test("a feature's lines and its Omnia titles", () => {
    const l = cardLines(callout(), {
      card: {
        name: "Mount Elbert",
        kind: "Summit",
        where: "Lake County, CO",
        elevationFt: 14433,
        population: null,
        listed: null,
        landmark: false,
        lon: -106.4453,
        lat: 39.1178,
      },
      ground: 4000,
    });
    expect(l.title).toBe("Mount Elbert");
    expect(l.kind).toBe("Summit · Lake County, CO");
    expect(l.facts[0]).toBe("Elevation 14,433 ft (4,399 m)");
    expect(l.omnia).toEqual(["Mount Elbert, Colorado", "Mount Elbert"]);
  });

  test("a town's population and a landmark's listing", () => {
    const l = cardLines(callout(), {
      card: {
        name: "Gillette's Grist Mill",
        kind: "Historic site",
        where: "Litchfield County, CT",
        elevationFt: null,
        population: null,
        listed: 1977,
        landmark: true,
        lon: -73,
        lat: 41.8,
      },
      ground: 100,
    });
    expect(l.facts).toContain("Ground ≈ 328 ft · 1-minute grid");
    expect(l.facts).toContain("National Register, listed 1977 · National Historic Landmark");
    const town = cardLines(callout(), {
      card: {
        name: "Middletown",
        kind: "Populated place",
        where: "Middlesex County, CT",
        elevationFt: 49,
        population: 47648,
        listed: null,
        landmark: false,
        lon: 0,
        lat: 0,
      },
      ground: null,
    });
    expect(town.facts).toContain("Population 47,648 · 2010 census");
  });

  test("without a feature the card says what the callout said", () => {
    const l = cardLines(callout({ title: "Map point", detail: "I-25 · 39.1° N" }), null);
    expect(l).toEqual({ title: "Map point", kind: "", facts: ["I-25 · 39.1° N"], omnia: [] });
    expect(cardLines(callout(), { card: null, ground: 1000 }).facts).toContain(
      "Ground ≈ 3,281 ft · 1-minute grid",
    );
  });

  test("the Omnia address", () => {
    expect(omniaUrl(["Mount Elbert, Colorado", "Mount Elbert"])).toBe(
      "omnia:article?title=Mount%20Elbert%2C%20Colorado&title=Mount%20Elbert",
    );
  });
});
