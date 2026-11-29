// geocode.ts over the committed statewide CT 1992 street ISO
// (test-fixtures/atlas-1992-ct-street.iso), read lazily as the build reads a
// national disc. The addresses are real streets with invented businesses.

import { beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { haversineMeters } from "../../../apps/atlas/network.ts";
import { StreetDisc, addressLine, askDisc, geocode, parseListingAddress } from "./geocode.ts";
import { discOrder } from "./years.ts";

let disc: StreetDisc;
beforeAll(async () => {
  disc = await StreetDisc.open(
    Bun.file(join(import.meta.dir, "../../../test-fixtures/atlas-1992-ct-street.iso")),
  );
});

describe("addressLine", () => {
  test("strips units and classifies", () => {
    expect(addressLine("152 Madison Ave  # 1406")).toEqual({
      kind: "street",
      line: "152 MADISON AVE",
    });
    expect(addressLine("40119 Murrieta Hot Springs Ste G3").line).toBe(
      "40119 MURRIETA HOT SPRINGS",
    );
    expect(addressLine("12A Main St").line).toBe("12 MAIN ST");
    expect(addressLine("PO Box 12").kind).toBe("pobox");
    expect(addressLine("RR 3 Box 36").kind).toBe("rural");
    expect(addressLine("Hwy 111").kind).toBe("nonumber");
    expect(addressLine("").kind).toBe("blank");
  });
});

describe("the ladder on CT 1992", () => {
  test("interpolates a number in range, by ZIP or by town", async () => {
    const byTown = await askDisc(
      disc,
      parseListingAddress("199 COW HILL RD", "CLINTON", "CT", "06413"),
    );
    expect(byTown.interpolated?.precision).toBe("interpolated");
    const at = byTown.interpolated;
    if (!at) throw new Error("expected a point");
    // Clinton, CT is about 41.28 N, 72.53 W.
    expect(haversineMeters(at.lon, at.lat, -72.53, 41.28)).toBeLessThan(8000);
  });

  test("a number out of range falls to the street's middle", async () => {
    const a = await askDisc(
      disc,
      parseListingAddress("99999 COW HILL RD", "CLINTON", "CT", "06413"),
    );
    expect(a.interpolated).toBeNull();
    expect(a.street?.precision).toBe("street");
  });

  test("a street unknown in the town falls to the ZIP's centroid", async () => {
    const g = await geocode([disc], parseListingAddress("12 NOWHERE LN", "CLINTON", "CT", "06413"));
    expect(g?.precision).toBe("zip");
    expect(g?.source).toBe(1992);
  });

  test("a PO box is placed at its ZIP only", async () => {
    const g = await geocode([disc], parseListingAddress("PO BOX 7", "CLINTON", "CT", "06413"));
    expect(g?.precision).toBe("zip");
  });

  test("nothing is matched in another state's shard", async () => {
    expect(
      await geocode([disc], parseListingAddress("199 COW HILL RD", "CLINTON", "RI", "02813")),
    ).toBeNull();
  });
});

describe("discOrder", () => {
  test("nearest street year first, a tie to the earlier", () => {
    expect(discOrder(1995)).toEqual([1992, 1999]);
    expect(discOrder(1996)).toEqual([1999, 1992]);
    expect(discOrder(1997)).toEqual([1999, 2000]);
    expect(discOrder(1998)).toEqual([1999, 2000]);
  });
});
