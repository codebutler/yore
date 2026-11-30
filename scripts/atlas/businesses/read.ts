// scripts/atlas/businesses/read.ts — the phone-directory dumps' readers: one
// per format, each the ONLY door a row comes in by (spec
// docs/superpowers/specs/2026-11-22-atlas-businesses-design.md, ruling 1).
//
// A reader looks at a row's business/residential flag before anything else.
// A residential row is counted and dropped right there: none of its fields
// is copied, kept, logged or returned. A row the reader cannot classify
// (wrong column count, broken quoting, a flag that is neither B nor R, a
// state or ZIP that is not one) is counted as malformed and dropped the same
// way, never echoed. Only business rows leave as `Listing`s.
//
// Formats (verified against the files on the NAS, 2026-11-22):
//   pd95    PhoneDisc Sept 1995 regional CSVs, quoted, 9 columns:
//           name, street, city, ST, zip(+4), B|R, SIC (6 digits), phone, ""
//   procd96 Pro CD ProPhone Business Phone 2nd ed. 1996, quoted CSV, 16
//           columns: name, "", house, street, "", city, ST, zip(+4), phone,
//           B, listed MM/YY, edition label, 4 empty. No SIC.
//   pd97    PhoneDisc 1997 2nd ed. and 1998 (`_B.txt`), tab-separated, 8
//           columns: name, street, city, ST, zip(+4), phone, B, SIC
//   abi98, abi99 (binary)  ABI Yellow Pages USA 1998 and 1999 discs, read
//           straight off their ISOs by abi.ts
//   sp2000  Select Phone 2000 businesses, quoted CSV with a header row, 27
//           columns (the export's Fields file): …, Business Indicator (16),
//           Latitude (17), Longitude (18), Geographic Precision (19), …
//
// Headless; no DOM. Bun reads the files as streams (never whole).

export type ListingFormat = "pd95" | "procd96" | "pd97" | "sp2000";

/** The listing years (the discs' editions). */
export const LISTING_YEARS = [1995, 1996, 1997, 1998, 1999, 2000, 2002] as const;
export type ListingYear = (typeof LISTING_YEARS)[number];

/** One business listing as its disc gives it. */
export interface Listing {
  year: ListingYear;
  name: string;
  /** The address line: house number and street, maybe a unit ("# 1406"). */
  street: string;
  city: string;
  /** USPS state code. */
  st: string;
  /** Five digits. */
  zip: string;
  /** The ZIP+4 extension, or "". */
  zip4: string;
  /** Ten digits, or "". */
  phone: string;
  fax?: string;
  /** Six-digit SIC codes, primary first (none on the 1996 disc). */
  sic: string[];
  /** "MM/YYYY" the listing began (Select Phone 2000's Listed Since), or "". */
  since: string;
  /** Select Phone 2000's own geocode, degrees, and its raw precision code. */
  lon?: number;
  lat?: number;
  prec?: number;
}

/** What a read saw. Residential rows are only ever counted. */
export interface ReadCounts {
  rows: number;
  business: number;
  residential: number;
  malformed: number;
  /** Business rows per state. */
  byState: Record<string, number>;
}

export function emptyCounts(): ReadCounts {
  return { rows: 0, business: 0, residential: 0, malformed: 0, byState: {} };
}

/**
 * One quoted-CSV line's fields, or null when the quoting is broken (an
 * unterminated quote, text after a closing quote). `""` inside a quoted
 * field is a quote.
 */
export function splitCsv(line: string): string[] | null {
  const out: string[] = [];
  let i = 0;
  const n = line.length;
  for (;;) {
    if (i < n && line.charCodeAt(i) === 34) {
      let s = "";
      i++;
      for (;;) {
        const q = line.indexOf('"', i);
        if (q < 0) return null;
        s += line.slice(i, q);
        if (line.charCodeAt(q + 1) === 34) {
          s += '"';
          i = q + 2;
          continue;
        }
        i = q + 1;
        break;
      }
      out.push(s);
      if (i === n) return out;
      if (line.charCodeAt(i) !== 44) return null;
      i++;
    } else {
      const c = line.indexOf(",", i);
      if (c < 0) {
        out.push(line.slice(i));
        return out;
      }
      out.push(line.slice(i, c));
      i = c + 1;
    }
  }
}

const STATE = /^[A-Z]{2}$/;
const ZIP = /^(\d{5})(?:-?(\d{4}))?$/;
const SIC = /^\d{6}$/;

/** A phone as ten digits ("212-410-6922", "(206) 363-0278"), or "". */
export function phoneDigits(s: string): string {
  const d = s.replace(/\D/g, "");
  return d.length === 10 ? d : "";
}

/**
 * A field as kept: cut at its first control character, whitespace collapsed.
 * PDMW9801_B.txt (1998 Midwest) carries the phone again after the state,
 * behind control bytes ("IL\x03\x0c309-799-9810\x03\x02"): the field is the
 * part before them.
 */
export function clean(s: string): string {
  // eslint-disable-next-line no-control-regex
  const cut = s.search(/[\x00-\x08\x0b-\x1f\x7f]/);
  return (cut < 0 ? s : s.slice(0, cut)).replace(/\s+/g, " ").trim();
}

/**
 * The business fields shared by every format, checked. Null when the state
 * or ZIP is not one (a garbled row: MIDWEST.CSV ends in binary noise).
 */
function listing(
  year: ListingYear,
  name: string,
  street: string,
  city: string,
  st: string,
  zip: string,
  phone: string,
  sic: string[],
  since = "",
): Listing | null {
  const z = ZIP.exec(clean(zip));
  const s = clean(st).toUpperCase();
  const n = clean(name);
  if (!z || !STATE.test(s) || !n) return null;
  return {
    year,
    name: n,
    street: clean(street),
    city: clean(city),
    st: s,
    zip: z[1] ?? "",
    zip4: z[2] ?? "",
    phone: phoneDigits(clean(phone)),
    sic: sic.map(clean).filter((c) => SIC.test(c)),
    since,
  };
}

/** Counts a kept listing (or a malformed row) and returns it. */
function keep(counts: ReadCounts, l: Listing | null): Listing | null {
  if (!l) {
    counts.malformed++;
    return null;
  }
  counts.business++;
  counts.byState[l.st] = (counts.byState[l.st] ?? 0) + 1;
  return l;
}

/**
 * One line of `format` (no line ending) as a business listing, or null. The
 * flag decides first: a residential row returns null having been counted,
 * and nothing of it is read further.
 */
export function readLine(
  format: ListingFormat,
  year: ListingYear,
  line: string,
  counts: ReadCounts,
): Listing | null {
  if (line === "") return null;
  counts.rows++;
  switch (format) {
    case "pd95": {
      const f = splitCsv(line);
      if (!f || f.length !== 9) return keep(counts, null);
      if (f[5] === "R") {
        counts.residential++;
        return null;
      }
      if (f[5] !== "B") return keep(counts, null);
      return keep(
        counts,
        listing(year, f[0] ?? "", f[1] ?? "", f[2] ?? "", f[3] ?? "", f[4] ?? "", f[7] ?? "", [
          f[6] ?? "",
        ]),
      );
    }
    case "procd96": {
      const f = splitCsv(line);
      if (!f || f.length !== 16) return keep(counts, null);
      if (f[9] === "R") {
        counts.residential++;
        return null;
      }
      if (f[9] !== "B") return keep(counts, null);
      const street = [f[2], f[3], f[4]].filter(Boolean).join(" ");
      return keep(
        counts,
        listing(year, f[0] ?? "", street, f[5] ?? "", f[6] ?? "", f[7] ?? "", f[8] ?? "", []),
      );
    }
    case "pd97": {
      const f = line.split("\t");
      if (f.length !== 8) return keep(counts, null);
      if (f[6] === "R") {
        counts.residential++;
        return null;
      }
      if (f[6] !== "B") return keep(counts, null);
      return keep(
        counts,
        listing(year, f[0] ?? "", f[1] ?? "", f[2] ?? "", f[3] ?? "", f[4] ?? "", f[5] ?? "", [
          f[7] ?? "",
        ]),
      );
    }
    case "sp2000": {
      const f = splitCsv(line);
      if (!f || f.length !== 27) return keep(counts, null);
      if (f[16] === "R") {
        counts.residential++;
        return null;
      }
      if (f[16] !== "B") {
        // The header row names the columns: it is not a row of data.
        if (f[16] === "Business Indicator") counts.rows--;
        else counts.malformed++;
        return null;
      }
      const l = listing(
        year,
        f[2] ?? "",
        f[3] ?? "",
        f[7] ?? "",
        f[8] ?? "",
        f[9] ?? "",
        f[10] ?? "",
        [f[12] ?? "", f[13] ?? "", f[14] ?? "", f[15] ?? ""],
        f[11] ?? "",
      );
      if (l) {
        const lat = Number(f[17]);
        const lon = Number(f[18]);
        const prec = Number(f[19]);
        if (f[17] && f[18] && Number.isFinite(lat) && Number.isFinite(lon) && lat !== 0) {
          l.lat = lat;
          l.lon = lon;
          l.prec = Number.isInteger(prec) ? prec : -1;
        }
      }
      return keep(counts, l);
    }
  }
}

/**
 * The lines of a byte stream, Latin-1 decoded (the dumps are 8-bit DOS/Windows
 * text), without their line endings.
 */
export async function* streamLines(stream: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const dec = new TextDecoder("latin1");
  let rest = "";
  for await (const chunk of stream) {
    const text = rest + dec.decode(chunk, { stream: true });
    let start = 0;
    for (;;) {
      const nl = text.indexOf("\n", start);
      if (nl < 0) break;
      const end = nl > start && text.charCodeAt(nl - 1) === 13 ? nl - 1 : nl;
      yield text.slice(start, end);
      start = nl + 1;
    }
    rest = text.slice(start);
  }
  rest += dec.decode();
  if (rest) yield rest.endsWith("\r") ? rest.slice(0, -1) : rest;
}

/** A source file: its path under the Phonebooks share, format and year. */
export interface SourceFile {
  path: string;
  format: ListingFormat;
  year: ListingYear;
}

/** The dumps, raw (uncompressed) under `Sources/`: streamed off the share. */
export const SOURCE_FILES: readonly SourceFile[] = [
  ...["MIDWEST", "MIDW2", "CENTRAL", "NORTHEAS", "SOUTHEAS", "WEST"].map(
    (f): SourceFile => ({
      path: `Sources/PhoneDisc.Sept.1995/${f}.CSV`,
      format: "pd95",
      year: 1995,
    }),
  ),
  {
    path: "Sources/Pro CD ProPhone - Business Phone - 2nd Edition 1996/Pro CD ProPhone - Business Phone - 2nd Edition 1996.txt",
    format: "procd96",
    year: 1996,
  },
  {
    path: "Sources/PhoneDisc 1997 2nd Edition/PhoneDisc 1997 Businesses.txt",
    format: "pd97",
    year: 1997,
  },
  ...["PDNE9801", "PDMW9801", "PDMA9801"].map(
    (f): SourceFile => ({ path: `Sources/PhoneDisc 1998/${f}_B.txt`, format: "pd97", year: 1998 }),
  ),
  {
    path: "Sources/Select Phone 2000/Select Phone 2000 Businesses.txt",
    format: "sp2000",
    year: 2000,
  },
];

/**
 * The binary discs, read by abi.ts. Yellow Pages USA 1998 (AY32738B) fills
 * 1998 only in the states the PhoneDisc 1998 export does not cover
 * (`PD_COVERED_MIN`), so a state has one 1998 source; Yellow Pages USA 1999
 * (YPPAN98) is the whole of 1999. The year is the edition's, as for
 * PhoneDisc 9801 (compiled in 1997, sold as 1998).
 */
export const ABI_DISCS = [
  {
    year: 1998,
    iso: "Sources/Yellow Pages USA - 1998 (AY32738B).cdr",
    layout: "abi98",
    dbd: "AYP98.dbd",
  },
  {
    year: 1999,
    iso: "Sources/Yellow Pages USA - 1999 (YPPAN98).cdr",
    layout: "abi99",
    dbd: "AYP98.dbd",
  },
] as const;

export const SUBSET_DISCS = [
  {
    year: 1997,
    iso: "Sources/PhoneDisc 1997 2nd Edition/Healthcare (HMYP786B).iso",
    layout: "health97",
    dbd: "HMD.DBD",
  },
  {
    year: 1997,
    iso: "Sources/PhoneDisc 1997 2nd Edition/FAX97_R2G.iso",
    layout: "fax97",
    dbd: "FAX.DBD",
  },
] as const;

/** A state a year's text dumps list at least this many businesses in is theirs alone. */
export const PD_COVERED_MIN = 1000;

/**
 * Business Credit Ratings USA 2002 (BrUsV21, December 2001): every state,
 * read straight off its ISO by brus.ts. The disc's own edition year.
 */
export const BRUS_DISCS = [
  {
    year: 2002,
    iso: "Sources/Business Credit Ratings USA 2002 (BrUsv21).iso",
    file: "BrUsV21.iu",
  },
] as const;

export const PHONEBOOKS_ROOT = "/Volumes/mediaz/Data/Phonebooks";
