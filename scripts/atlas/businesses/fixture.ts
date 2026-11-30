// scripts/atlas/businesses/fixture.ts — the synthetic Connecticut fixture's
// listings (test-fixtures/atlas-businesses-ct.iso): invented businesses on
// real Middlesex County streets read from the committed CT 1992 street ISO.
// No row comes from a phone directory: the names, phones (the 555 exchange)
// and SICs are made up here, deterministically, so the fixture can be
// committed and rebuilt byte for byte. Headless.
//
//   bun scripts/atlas/businesses/fixture.ts --out test-fixtures/atlas-businesses-ct.iso

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { foldWord } from "../../../apps/atlas/tiger/vocab.ts";
import type { AddressEntry } from "../../../apps/atlas/tiger/format.ts";
import { StreetDisc } from "./geocode.ts";
import { LISTING_YEARS, type Listing } from "./read.ts";
import { SpillWriter } from "./spill.ts";

export const CT_STREET_ISO = join(
  import.meta.dir,
  "../../../test-fixtures/atlas-1992-ct-street.iso",
);

const FIRST = [
  "Harbor",
  "Quarry",
  "Elm",
  "Riverside",
  "Shad",
  "Brownstone",
  "Cove",
  "Mill",
  "Laurel",
  "Valley",
  "Ferry",
  "Pine",
];
const KIND: readonly [string, string][] = [
  ["Diner", "581208"],
  ["Pizza", "581222"],
  ["Market", "541105"],
  ["Service Station", "554101"],
  ["Motor Inn", "701101"],
  ["Family Practice", "801101"],
  ["Savings Bank", "602101"],
  ["Congregational Church", "866107"],
  ["Beauty Salon", "723106"],
  ["Carpentry", "175101"],
  ["Antiques", "593201"],
  ["Hardware", "525104"],
  ["Cinema", "783201"],
  ["Insurance Agency", "641112"],
];
/** Which years each business is listed in (a bit per LISTING_YEARS entry): opened, closed, gone and back. */
const SPANS = [0b111111, 0b000111, 0b111000, 0b111110, 0b000001, 0b111011, 0b001111, 0b100000];

/** A small deterministic generator (an LCG), so the fixture is the same every build. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

function title(w: string): string {
  return w
    .split(" ")
    .map((x) => (/^\d/.test(x) ? x.toLowerCase() : x.charAt(0) + x.slice(1).toLowerCase()))
    .join(" ");
}

/** Middlesex County streets on the CT 1992 disc with a usable range: an entry each. */
export async function middlesexStreets(disc: StreetDisc, count: number): Promise<AddressEntry[]> {
  const towns = new Set(
    disc.places.localities.filter((l) => l.state === "09" && l.county === "007").map((l) => l.code),
  );
  const all: AddressEntry[] = [];
  for (const core of await disc.coresOf("09"))
    for (const e of await disc.lookup("09", core))
      if (towns.has(e.cousub) && e.zip && !e.imputed && Math.abs(e.to - e.from) >= 20) {
        all.push(e);
        break;
      }
  // Spread over the alphabet (and so over the county's towns).
  const step = Math.max(1, Math.floor(all.length / count));
  return all.filter((_, i) => i % step === 0).slice(0, count);
}

/** The fixture's listings, every year. */
export async function fixtureListings(disc: StreetDisc): Promise<Listing[]> {
  const streets = await middlesexStreets(disc, 120);
  const town = new Map(
    disc.places.localities.filter((l) => l.state === "09").map((l) => [l.code, l.name]),
  );
  const r = rng(1995);
  const out: Listing[] = [];
  for (const [i, e] of streets.entries()) {
    const [kind, sic] = KIND[i % KIND.length] ?? ["Shop", "599901"];
    const name = `${FIRST[Math.floor(r() * FIRST.length)] ?? "Elm"} ${kind}`;
    const lo = Math.min(e.from, e.to);
    const hi = Math.max(e.from, e.to);
    let n = lo + Math.floor(r() * (hi - lo));
    if ((n - e.from) % 2 !== 0) n++;
    if (n > hi) n -= 2;
    const street = `${String(n)} ${title([e.dirp, e.core, e.type, e.dirs].filter(Boolean).join(" "))}`;
    const city = title(foldWord(town.get(e.cousub) ?? ""));
    const phone = `860555${String(1000 + i).padStart(4, "0")}`;
    const span = SPANS[i % SPANS.length] ?? 0b11111;
    for (const [yi, year] of LISTING_YEARS.entries()) {
      if (!((span >> yi) & 1)) continue;
      out.push({
        year,
        // The 1995 and 1997–1998 discs print names in capitals, as the real ones do.
        name: year === 1996 || year === 2000 ? name : name.toUpperCase(),
        street: year === 1996 || year === 2000 ? street : street.toUpperCase(),
        city: year === 1996 || year === 2000 ? city : city.toUpperCase(),
        st: "CT",
        zip: e.zip,
        zip4: "",
        phone,
        // The 1996 disc has no SIC.
        sic: year === 1996 ? [] : [sic],
        since: year === 2000 ? "06/1991" : "",
      });
    }
  }
  // Three that exercise the ladder: a PO box (ZIP centre), a number past the
  // street's ranges (its middle) and a street the town does not have (ZIP).
  const first = streets[0];
  if (first) {
    const city = title(foldWord(town.get(first.cousub) ?? ""));
    const base = { st: "CT", zip: first.zip, zip4: "", since: "", city };
    out.push({
      ...base,
      year: 1997,
      name: "PO BOX ANTIQUES",
      street: "PO BOX 12",
      phone: "8605559001",
      sic: ["593201"],
    });
    out.push({
      ...base,
      year: 1997,
      name: "FAR END FEED STORE",
      street: `99999 ${[first.dirp, first.core, first.type].filter(Boolean).join(" ")}`,
      phone: "8605559002",
      fax: "8605550199",
      sic: ["519101"],
    });
    out.push({
      ...base,
      year: 1997,
      name: "NOWHERE LANE BAKERY",
      street: "12 NOWHERE LN",
      phone: "8605559003",
      sic: ["546102"],
    });
  }
  return out;
}

/** Spills the fixture's listings into a work directory, as ingest.ts would. */
export async function spillFixture(disc: StreetDisc, work: string): Promise<void> {
  const listings = await fixtureListings(disc);
  for (const year of LISTING_YEARS) {
    const w = new SpillWriter(work, year);
    for (const l of listings) if (l.year === year) w.add(l);
    await w.close();
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const out = args[args.indexOf("--out") + 1];
  if (!out) throw new Error("usage: fixture.ts --out <iso>");
  const { buildState, outPath } = await import("./state.ts");
  const { buildBusinessesDisc } = await import("../build-businesses-disc.ts");
  const { mkdirSync, writeFileSync } = await import("node:fs");
  const { gzipSync } = await import("node:zlib");
  const disc = await StreetDisc.open(Bun.file(CT_STREET_ISO));
  const work = mkdtempSync(join(tmpdir(), "biz-fixture-"));
  try {
    await spillFixture(disc, work);
    // The one street disc the fixture has stands in for every year's.
    const discs = new Map([
      [1992, disc],
      [1999, disc],
      [2000, disc],
    ]);
    const { geocodeYear, writeGeo } = await import("./geo.ts");
    for (const year of LISTING_YEARS)
      writeGeo(work, year, "CT", await geocodeYear("CT", year, work, discs));
    const { rows, counts } = await buildState("CT", work);
    mkdirSync(join(work, "out"), { recursive: true });
    writeFileSync(outPath(work, "CT"), gzipSync(rows.map((x) => JSON.stringify(x)).join("\n")));
    writeFileSync(join(work, "out", "CT.json"), JSON.stringify(counts));
    const report = buildBusinessesDisc({ work, out });
    console.log(
      `${out}: ${String(report.bytes)} bytes, ${String(report.entries)} entries, sha256 ${report.sha256}`,
    );
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
