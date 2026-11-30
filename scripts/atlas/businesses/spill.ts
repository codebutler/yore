// scripts/atlas/businesses/spill.ts — business listings on local disk between
// the build's passes: one gzip TSV per (year, state) under a work directory.
// Only `Listing`s are ever written here, and a Listing is a business row
// (read.ts drops residential rows before one exists). Headless.

import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  type WriteStream,
} from "node:fs";
import { join } from "node:path";
import { createGunzip, createGzip, type Gzip } from "node:zlib";
import type { Listing, ListingYear } from "./read.ts";

const COLUMNS = 13;

/** A listing as one TSV line (fields never hold tabs or line breaks: read.ts collapses whitespace). */
export function listingLine(l: Listing): string {
  return [
    String(l.year),
    l.name,
    l.street,
    l.city,
    l.st,
    l.zip,
    l.zip4,
    l.phone,
    l.sic.join(","),
    l.since,
    l.lon === undefined ? "" : l.lon.toFixed(6),
    l.lat === undefined ? "" : l.lat.toFixed(6),
    l.prec === undefined ? "" : String(l.prec),
    ...(l.fax ? [l.fax] : []),
  ].join("\t");
}

/** A TSV line back to a listing; throws on a line this module did not write. */
export function parseListingLine(line: string): Listing {
  const f = line.split("\t");
  if (f.length !== COLUMNS && f.length !== COLUMNS + 1)
    throw new Error(`spill: a line with ${String(f.length)} columns`);
  const at = (i: number) => f[i] ?? "";
  const l: Listing = {
    year: Number(at(0)) as ListingYear,
    name: at(1),
    street: at(2),
    city: at(3),
    st: at(4),
    zip: at(5),
    zip4: at(6),
    phone: at(7),
    sic: at(8) ? at(8).split(",") : [],
    since: at(9),
  };
  if (at(13)) l.fax = at(13);
  if (at(10) !== "") {
    l.lon = Number(at(10));
    l.lat = Number(at(11));
    l.prec = Number(at(12));
  }
  return l;
}

export function spillPath(work: string, year: number, st: string): string {
  return join(work, String(year), `${st}.tsv.gz`);
}

/** Writes one year's listings, a gzip stream per state opened on first sight. */
export class SpillWriter {
  readonly #work: string;
  readonly #year: number;
  readonly #open = new Map<string, { gz: Gzip; out: WriteStream; buf: string[] }>();
  constructor(work: string, year: number) {
    this.#work = work;
    this.#year = year;
    mkdirSync(join(work, String(year)), { recursive: true });
  }
  add(l: Listing): void {
    let s = this.#open.get(l.st);
    if (!s) {
      const gz = createGzip({ level: 1 });
      const out = createWriteStream(spillPath(this.#work, this.#year, l.st));
      gz.pipe(out);
      s = { gz, out, buf: [] };
      this.#open.set(l.st, s);
    }
    s.buf.push(listingLine(l));
    if (s.buf.length >= 2000) {
      s.gz.write(`${s.buf.join("\n")}\n`);
      s.buf = [];
    }
  }
  async close(): Promise<void> {
    await Promise.all(
      [...this.#open.values()].map(
        (s) =>
          new Promise<void>((resolve, reject) => {
            if (s.buf.length) s.gz.write(`${s.buf.join("\n")}\n`);
            s.out.on("finish", resolve);
            s.out.on("error", reject);
            s.gz.end();
          }),
      ),
    );
    this.#open.clear();
  }
}

/** A (year, state) spill's listings; none when it was never written. */
export async function readSpill(work: string, year: number, st: string): Promise<Listing[]> {
  const path = spillPath(work, year, st);
  if (!existsSync(path)) return [];
  const out: Listing[] = [];
  let rest = "";
  for await (const chunk of createReadStream(path).pipe(createGunzip())) {
    const text = rest + (chunk as Buffer).toString("utf8");
    const lines = text.split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) if (line) out.push(parseListingLine(line));
  }
  if (rest) out.push(parseListingLine(rest));
  return out;
}
