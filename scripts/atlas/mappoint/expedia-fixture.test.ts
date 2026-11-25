// The committed Connecticut fixture of the 1997 street disc
// (test-fixtures/atlas-1997-streets-ct.iso, built by
// scripts/atlas/build-expedia-edition.mjs --state 09): its record matches
// its pin, and its meta says a drawn-only Expedia street disc.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { comparePin, type Json } from "../tiger/compare-pin.ts";
import { isoMeta, isoReader } from "../tiger/iso-files.ts";

const root = new URL("../../../test-fixtures/", import.meta.url);
const read = (p: string) => readFileSync(new URL(p, root));

describe("the 1997 Expedia street disc, Connecticut", () => {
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
});
