// The committed Connecticut fixture of the 1997 street disc
// (test-fixtures/atlas-1997-streets-ct.iso, built by
// scripts/atlas/build-expedia-edition.mjs --state 09): its record matches
// its pin, its meta says an Expedia street disc with no routing, and Find
// searches its addresses (GeoStreetFind's ranges, spec § 5.9).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { comparePin, type Json } from "../tiger/compare-pin.ts";
import { isoMeta, isoReader, tigerFilesFromIso } from "../tiger/iso-files.ts";
import { searchAddress } from "../../../apps/atlas/address-search.ts";
import { haversineMeters } from "../../../apps/atlas/network.ts";
import { openAddressShard } from "../../../apps/atlas/tiger/address3.ts";
import { openTigerSource } from "../../../apps/atlas/tiger/plan.ts";

const root = new URL("../../../test-fixtures/", import.meta.url);
const read = (p: string) => readFileSync(new URL(p, root));

describe("commercial street discs, Connecticut", () => {
  test("the fixture is the disc its record and pin describe", () => {
    const iso = read("atlas-1997-streets-ct.iso");
    const record = JSON.parse(read("atlas-1997-streets-ct.iso.json").toString()) as Json;
    const pin = JSON.parse(read("tiger/pins/atlas-1997-streets-ct.json").toString()) as Json;
    expect(comparePin(record, pin)).toEqual([]);
    expect(createHash("sha256").update(iso).digest("hex")).toBe(
      (record as { sha256: string }).sha256,
    );
    expect(iso.length).toBe((record as { bytes: number }).bytes);
  });

  test("its meta: street format, codes expedia, NAD83, no routing, Connecticut", async () => {
    const meta = isoMeta(await isoReader(new Uint8Array(read("atlas-1997-streets-ct.iso")))) as {
      format: string;
      datum: string;
      routing?: number;
      volumeLabel: string;
      tiger: { year: number; codes: string; states: string[]; classes: [string, string | null][] };
    };
    expect(meta.format).toBe("street");
    expect(meta.datum).toBe("NAD83");
    expect(meta.routing).toBeUndefined();
    expect(meta.volumeLabel).toBe("Atlas Sts 1997");
    expect(meta.tiger.year).toBe(1997);
    expect(meta.tiger.codes).toBe("expedia");
    expect(meta.tiger.states).toEqual(["09"]);
    expect(meta.tiger.classes.map((c) => c[0]).sort()).toEqual(["EXP", "EXP-A", "EXP-P", "EXP-S"]);
    expect(meta.tiger.classes.every((c) => c[1] === null)).toBe(true);
  });

  test("2004 disc matches its source record and has no routing graph", async () => {
    const iso = read("atlas-2004-streets-ct.iso");
    const record = JSON.parse(read("atlas-2004-streets-ct.iso.json").toString()) as {
      sha256: string;
      bytes: number;
      counts: { ranges: number };
    };
    expect(createHash("sha256").update(iso).digest("hex")).toBe(record.sha256);
    expect(iso.length).toBe(record.bytes);
    expect(record.counts.ranges).toBe(285451);
    const meta = isoMeta(await isoReader(new Uint8Array(iso)));
    expect(meta).toMatchObject({
      format: "street",
      volumeLabel: "Atlas Sts 2004",
      tiger: { year: 2004, states: ["09"] },
    });
    expect(meta).not.toHaveProperty("routing");
  });

  test.each([1997, 2004])("%i finds an address by town and ZIP", async (year) => {
    const files = await tigerFilesFromIso(
      new Uint8Array(read(`atlas-${String(year)}-streets-ct.iso`)),
    );
    const src = await openTigerSource(files);
    const shards = (st: string) => {
      const blob = files.address[st];
      if (!blob) return Promise.reject(new Error(`no shard for ${st}`));
      return openAddressShard(blob, (id) => src.homeTile(id));
    };
    for (const q of ["500 Main St, Middletown", "500 Main St 06457"]) {
      const a = await searchAddress(src, shards, `atlas-${String(year)}-streets`, q);
      if (a.kind !== "hits") throw new Error(`${q}: ${JSON.stringify(a)}`);
      const hit = a.hits[0];
      expect(hit?.label).toBe("500 Main St");
      expect(hit?.detail).toBe("Middletown, CT 06457");
      // Downtown Middletown's Main Street, not some other town's.
      expect(haversineMeters(hit?.lon ?? 0, hit?.lat ?? 0, -72.6506, 41.5623)).toBeLessThan(1500);
    }
  });
});
