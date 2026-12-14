// scripts/atlas/tiger/layouts.ts
// TIGER/Line record layouts, as tables: each field is [begin, end] in 1-based
// inclusive columns, exactly as the Census data dictionaries print them (1992
// TIGER/Line Chapter 6; TIGER/Line 2000 and 2006 Second Edition Chapter 6;
// 1999 from dictionaries/1999.json, compared column by column in
// dictionaries.test.ts), checked against the Middlesex County, CT files under test-fixtures/tiger/.
// Record lengths exclude the CRLF that ends every line.
//
// Releases share layouts in FAMILIES (F92: 1992; L99: 1999 and 2000; L02:
// 2002 through 2006). A family's table holds the layouts as its transcribed
// releases print them; a release that prints a record differently gets a
// per-release override, never a family edit. A release reads only the record
// types listed in RELEASE_TYPES, which lists a release once its own data
// dictionary has been read and checked against its layouts (dictionaries/);
// until then every lookup for it throws, so no column is ever taken from a
// record length or from another release's dictionary.
//
// Field kinds say how reader.ts validates a field:
//   int     — required unsigned integer (leading blanks allowed)
//   int?    — unsigned integer or blank
//   digits  — a code of digits or blank, kept as a string ("06413", "007")
//   coord   — required signed integer microdegrees ("-72553934", "+41317214")
//   coord?  — signed integer or blank
//   flag    — one digit or blank
//   text    — free text, trimmed
//   raw     — free text, trimmed, not validated (address numbers may be "10-01")

export type Vintage = 1990 | 1992 | 1999 | 2000 | 2001 | 2002 | 2003 | 2004 | 2005 | 2006;
export type LayoutFamily = "F92" | "L99" | "L02";
export type RecordType = "1" | "2" | "4" | "5" | "6" | "7" | "C" | "NAM";

export type FieldKind = "int" | "int?" | "digits" | "coord" | "coord?" | "flag" | "text" | "raw";
export interface Field {
  readonly begin: number;
  readonly end: number;
  readonly kind: FieldKind;
}
export interface Layout {
  /** Record length without the line ending. */
  readonly length: number;
  /** What column 1 must hold; null when the layout has no record-type tag. */
  readonly tag: string | null;
  readonly fields: Readonly<Record<string, Field>>;
}

const f = (begin: number, end: number, kind: FieldKind): Field => ({ begin, end, kind });

const RT1: Layout = {
  length: 228,
  tag: "1",
  fields: {
    TLID: f(6, 15, "int"),
    SIDE1: f(16, 16, "flag"),
    FEDIRP: f(18, 19, "text"),
    FENAME: f(20, 49, "text"),
    FETYPE: f(50, 53, "text"),
    FEDIRS: f(54, 55, "text"),
    CFCC: f(56, 58, "text"),
    FRADDL: f(59, 69, "raw"),
    TOADDL: f(70, 80, "raw"),
    FRADDR: f(81, 91, "raw"),
    TOADDR: f(92, 102, "raw"),
    FRIADDL: f(103, 103, "flag"),
    TOIADDL: f(104, 104, "flag"),
    FRIADDR: f(105, 105, "flag"),
    TOIADDR: f(106, 106, "flag"),
    ZIPL: f(107, 111, "digits"),
    ZIPR: f(112, 116, "digits"),
    STATEL: f(131, 132, "digits"),
    STATER: f(133, 134, "digits"),
    COUNTYL: f(135, 137, "digits"),
    COUNTYR: f(138, 140, "digits"),
    // 1992 names these FMCDL/FMCDR and FPLL/FPLR; same columns, same codes.
    COUSUBL: f(141, 145, "digits"),
    COUSUBR: f(146, 150, "digits"),
    PLACEL: f(161, 165, "digits"),
    PLACER: f(166, 170, "digits"),
    FRLONG: f(191, 200, "coord"),
    FRLAT: f(201, 209, "coord"),
    TOLONG: f(210, 219, "coord"),
    TOLAT: f(220, 228, "coord"),
  },
};

/** RT2 carries ten shape points from column 19: LONG 10 columns, LAT 9. */
export const RT2_POINTS = 10;
export const RT2_FIRST_POINT = 19;
const RT2: Layout = {
  length: 208,
  tag: "2",
  fields: {
    TLID: f(6, 15, "int"),
    RTSQ: f(16, 18, "int"),
    ...Object.fromEntries(
      Array.from({ length: RT2_POINTS }, (_, i): [string, Field][] => {
        const at = RT2_FIRST_POINT + i * 19;
        return [
          [`LONG${String(i + 1)}`, f(at, at + 9, "coord")],
          [`LAT${String(i + 1)}`, f(at + 10, at + 18, "coord")],
        ];
      }).flat(),
    ),
  },
};

const RT4: Layout = {
  length: 58,
  tag: "4",
  fields: {
    TLID: f(6, 15, "int"),
    // Blank in a few 1992 continuation records (FL 1992 TGR12039.F54 line 562,
    // eleven counties nationally): read as filed after the TLID's others.
    RTSQ: f(16, 18, "int?"),
    FEAT1: f(19, 26, "int?"),
    FEAT2: f(27, 34, "int?"),
    FEAT3: f(35, 42, "int?"),
    FEAT4: f(43, 50, "int?"),
    FEAT5: f(51, 58, "int?"),
  },
};

const RT5_1992_2000: Layout = {
  length: 52,
  tag: "5",
  fields: {
    FEAT: f(7, 14, "int"),
    FEDIRP: f(15, 16, "text"),
    FENAME: f(17, 46, "text"),
    FETYPE: f(47, 50, "text"),
    FEDIRS: f(51, 52, "text"),
  },
};

const RT5_2006: Layout = {
  length: 56,
  tag: "5",
  fields: {
    FEAT: f(11, 18, "int"),
    FEDIRP: f(19, 20, "text"),
    FENAME: f(21, 50, "text"),
    FETYPE: f(51, 54, "text"),
    FEDIRS: f(55, 56, "text"),
  },
};

const RT6: Layout = {
  length: 76,
  tag: "6",
  fields: {
    TLID: f(6, 15, "int"),
    RTSQ: f(16, 18, "int"),
    FRADDL: f(19, 29, "raw"),
    TOADDL: f(30, 40, "raw"),
    FRADDR: f(41, 51, "raw"),
    TOADDR: f(52, 62, "raw"),
    FRIADDL: f(63, 63, "flag"),
    TOIADDL: f(64, 64, "flag"),
    FRIADDR: f(65, 65, "flag"),
    TOIADDR: f(66, 66, "flag"),
    ZIPL: f(67, 71, "digits"),
    ZIPR: f(72, 76, "digits"),
  },
};

/**
 * RT7's FILE (the state and county code), which the reader does not keep
 * but checks: BV "No" in every transcribed dictionary, filed blank once in CT
 * (2002 TGR09001.RT7 line 74). Not a layout field, so the layouts stay as
 * the families print them.
 */
export const RT7_FILE = { begin: 6, end: 10 } as const;

const RT7: Layout = {
  length: 74,
  tag: "7",
  fields: {
    LAND: f(11, 20, "int"),
    CFCC: f(22, 24, "text"),
    LANAME: f(25, 54, "text"),
    LALONG: f(55, 64, "coord?"),
    LALAT: f(65, 73, "coord?"),
  },
};

function rtc(length: number, nameBegin: number): Layout {
  return {
    length,
    tag: "C",
    fields: {
      STATE: f(6, 7, "digits"),
      COUNTY: f(8, 10, "digits"),
      DATAYR: f(11, 14, "raw"),
      FIPS: f(15, 19, "digits"),
      ENTITY: f(25, 25, "text"),
      NAME: f(nameBegin, nameBegin + 59, "text"),
    },
  };
}

/** 1992's `TGR92Sss.NAM` (TIGER1992/Documentation/TGR92NAM.txt). */
const NAM_1992: Layout = {
  length: 80,
  tag: null,
  fields: {
    RT: f(1, 2, "int"),
    STATE: f(3, 4, "digits"),
    COUNTY: f(5, 7, "digits"),
    FIPS55: f(8, 12, "digits"),
    NAME: f(13, 72, "text"),
  },
};

/** The layout family each release belongs to. */
export const FAMILY: Record<Vintage, LayoutFamily> = {
  1990: "F92",
  1992: "F92",
  1999: "L99",
  2000: "L99",
  2001: "L99",
  2002: "L02",
  2003: "L02",
  2004: "L02",
  2005: "L02",
  2006: "L02",
};

/**
 * Each family's layouts, as its transcribed releases print them: F92 from the
 * 1992 dictionary, L99 from 2000's, L02 from 2006's. 1992 files its entity
 * names in the state's NAM file; the later families in RTC.
 */
const FAMILY_LAYOUTS: Record<LayoutFamily, Partial<Record<RecordType, Layout>>> = {
  F92: { "1": RT1, "2": RT2, "4": RT4, "5": RT5_1992_2000, "6": RT6, "7": RT7, NAM: NAM_1992 },
  L99: { "1": RT1, "2": RT2, "4": RT4, "5": RT5_1992_2000, "6": RT6, "7": RT7, C: rtc(112, 53) },
  L02: { "1": RT1, "2": RT2, "4": RT4, "5": RT5_2006, "6": RT6, "7": RT7, C: rtc(122, 63) },
};

/** Layouts a release prints differently from its family's table. None yet. */
const RELEASE_OVERRIDES: Partial<Record<Vintage, Partial<Record<RecordType, Layout>>>> = {};

/**
 * The record types read from each release whose dictionary has been read.
 * 1992's NAM is the state's name file (`TGR92Sss.NAM`); every other type is
 * one per county.
 */
export const RELEASE_TYPES: Partial<Record<Vintage, readonly RecordType[]>> = {
  1990: ["1", "2", "4", "5", "6", "7", "NAM"],
  1992: ["1", "2", "4", "5", "6", "7", "NAM"],
  // dictionaries/1999.json prints every field of these at L99's columns (RT5
  // 52 characters with FILE, no VERSION; RTC 112 with NAME at 53), so 1999
  // needs no override.
  1999: ["1", "2", "4", "5", "6", "7", "C"],
  2000: ["1", "2", "4", "5", "6", "7", "C"],
  2001: ["1", "2", "4", "5", "6", "7", "C"],
  // dictionaries/2002.json, 2003.json and 2005.json print every field the
  // reader uses at L02's (2006's) columns: RT5 56 characters with FEAT at
  // 11–18, RTC 122 with NAME at 63. What fills RTC's 53–62 differs (2002:
  // reserved RS-C1/RS-C2; 2003 and 2005: CSACNECTA, CBSANECTA, COMMREG,
  // RS-C2), but the reader reads none of it, so none needs an override.
  2002: ["1", "2", "4", "5", "6", "7", "C"],
  2003: ["1", "2", "4", "5", "6", "7", "C"],
  2004: ["1", "2", "4", "5", "6", "7", "C"],
  2005: ["1", "2", "4", "5", "6", "7", "C"],
  2006: ["1", "2", "4", "5", "6", "7", "C"],
};

/** "RT1", "RTC", or "NAM": how the dictionaries name a record type. */
function recordTypeLabel(type: RecordType): string {
  return type === "NAM" ? "NAM" : `RT${type}`;
}

/** A release's layout for one record type: its override, else its family's. */
export function layoutFor(type: RecordType, vintage: Vintage): Layout {
  const layout = RELEASE_TYPES[vintage]?.includes(type)
    ? (RELEASE_OVERRIDES[vintage]?.[type] ?? FAMILY_LAYOUTS[FAMILY[vintage]][type])
    : undefined;
  if (!layout) {
    throw new Error(
      `TIGER/Line ${String(vintage)} has no transcribed layout for ${recordTypeLabel(type)}`,
    );
  }
  return layout;
}
