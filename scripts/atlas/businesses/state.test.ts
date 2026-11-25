// state.ts's joining of one business's listings across years, and the
// synthetic CT fixture built through the whole pipeline.

import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { creditRatingsPrecision, precisionRank } from "./geo.ts";
import { joinKeys, nameTokens, sameBusiness, selectPhonePrecision } from "./state.ts";
import { isoBlobs } from "./geocode.ts";
import {
  decodeTile,
  parseBusinessesMeta,
  readTileDirectory,
  type TileColumns,
} from "../../../apps/atlas/businesses/format.ts";
import { gunzipSync } from "node:zlib";

describe("joining", () => {
  test("names that share a telling word at one phone are one business", () => {
    const a = nameTokens("Horton R H International");
    const b = nameTokens("R H HORTON INTL");
    expect(sameBusiness("p", a, b)).toBe(true);
  });
  test("a new business at an old one's phone and address is not", () => {
    expect(
      sameBusiness(
        "p",
        nameTokens("Abdows Big Boy Of Avon"),
        nameTokens("Bickford's Family Restaurant"),
      ),
    ).toBe(false);
  });
  test("an address match needs two shared words and half the shorter name", () => {
    expect(
      sameBusiness(
        "a",
        nameTokens("Brunoli Fred & Sons Inc"),
        nameTokens("Fred Brunoli & Sons Inc"),
      ),
    ).toBe(true);
    expect(
      sameBusiness(
        "a",
        nameTokens("Prudential Connecticut Realty"),
        nameTokens("Compass Realty Of Greater Hartford"),
      ),
    ).toBe(false);
  });
  test("keys: the name key always, phone and address when there are any", () => {
    expect(
      joinKeys({ name: "Elm Diner", street: "12 Main St", zip: "06457", phone: "" }).map(
        (k) => k[0],
      ),
    ).toEqual(["n", "a"]);
    expect(
      joinKeys({ name: "Elm Diner", street: "12 Main St", zip: "06457", phone: "8605550100" }).map(
        (k) => k[1],
      ),
    ).toContain("p:8605550100|06457|12");
  });
});

describe("Select Phone 2000's precision codes", () => {
  test("3 an address, 1 and 2 a ZIP+4, 0 a ZIP", () => {
    expect([3, 2, 1, 0].map(selectPhonePrecision)).toEqual([0, 1, 1, 2]);
  });
});

describe("Credit Ratings 2002's own points", () => {
  test("an address point, never anything else", () => {
    expect([1, 0].map(creditRatingsPrecision)).toEqual([0, 2]);
    // ZIP+4 (3) ranks between the street's middle (1) and the ZIP's centre (2).
    expect([0, 1, 3, 2, 9].map(precisionRank)).toEqual([0, 1, 2, 3, 9]);
  });
});

describe("the committed synthetic fixture", () => {
  test("opens, and every year's businesses are on it", async () => {
    const at = await isoBlobs(
      Bun.file(join(import.meta.dir, "../../../test-fixtures/atlas-businesses-ct.iso")),
    );
    const meta = JSON.parse(
      gunzipSync(new Uint8Array(await at("/meta.json").arrayBuffer())).toString(),
    ) as {
      format: string;
      businesses: unknown;
    };
    expect(meta.format).toBe("businesses");
    const m = parseBusinessesMeta(meta.businesses);
    expect(m.states).toEqual(["CT"]);
    expect(m.coverage.CT).toEqual([1995, 1996, 1997, 1998, 1999, 2000]);
    const blob = at(`/${m.tiles}`);
    const dir = await readTileDirectory(blob);
    let n = 0;
    for (const t of dir) {
      const packed = new Uint8Array(await blob.slice(t.offset, t.offset + t.length).arrayBuffer());
      const { inflateRawSync } = await import("node:zlib");
      const rows = decodeTile(
        JSON.parse(inflateRawSync(packed).toString()) as TileColumns,
        m.states,
      );
      expect(rows.length).toBe(t.count);
      for (const r of rows) {
        // Middlesex County, CT.
        expect(r.lon / 1e5).toBeGreaterThan(-72.8);
        expect(r.lon / 1e5).toBeLessThan(-72.3);
        expect(r.phone.slice(3, 6)).toBe("555");
      }
      n += rows.length;
    }
    expect(n).toBe(m.count);
    expect(n).toBeGreaterThan(100);
  });
});

describe("coverage", () => {
  test("a year with a handful of strays does not cover a state", async () => {
    const { coveredYears } = await import("../build-businesses-disc.ts");
    const y = (n: number) => ({
      listings: n,
      addresses: 0,
      interpolated: 0,
      street: 0,
      zip: 0,
      unmatched: 0,
      ownPoint: 0,
      byKind: {},
    });
    expect(
      coveredYears({
        years: {
          "1995": y(150000),
          "1996": y(200000),
          "1997": y(155000),
          "1998": y(1),
          "2000": y(160000),
        },
      }),
    ).toEqual([1995, 1996, 1997, 2000]);
  });
});
