// The NHPN editions' sources: for each gap year, the one member of an NTAD
// archive on the National Transportation Library's blob store that holds its
// National Highway Planning Network vintage. Each member is read with an HTTP
// range (as the history disc reads 1995's, history/sources.ts) and pinned by
// its inflated bytes and sha256, so a build reads exactly what was measured.
//
// The archives are ROSA P dot/54952's two dataset zips (DS6 1995–2003, DS7
// 2004–2015). ROSA P's own pages refuse automated agents; its listing was
// read from the Wayback Machine (capture 20251007124917), and the archives
// themselves are on ntlrepository.blob.core.windows.net, which has no
// robots.txt. Every member's vintage is in its name and its metadata
// (.MET "Version 2 Release 0" 1996, "Version 2.1" 1997, "Version 2.2" 1999;
// nhpnlin.txt "NHPN 2004.06"). NTAD1998_SHP_Final_NHPN.zip is not listed:
// its link table is byte-identical to 1997's (the 1997 data republished).
//
// Pure and headless.

import { HISTORY_USER_AGENT } from "../history/sources.ts";

/** A year with an NHPN edition: a year no TIGER/Line copy survives for. */
export type NhpnYear = 1995 | 1997 | 1998 | 2004;

export const NHPN_YEARS: readonly NhpnYear[] = [1995, 1997, 1998, 2004];

/** Whether a number is an NHPN edition year. */
export function isNhpnYear(y: number): y is NhpnYear {
  return (NHPN_YEARS as readonly number[]).includes(y);
}

/**
 * How a vintage's files are laid out (nhpn/read.ts asserts every field):
 * `t01` 1995's NHPN_1996 shapes with the NHPN_T01 link table; `tl1` 1997's
 * with NHPN_TL1 keyed LINKID; `tl1-line` 1998's with nhpn_tl1 keyed LINE_ID
 * (text state codes, the class field spelled FLCASS); `lin` 2004's nhpnlin,
 * whose shape table carries the attributes itself.
 */
export type NhpnLayout = "t01" | "tl1" | "tl1-line" | "lin";

export interface NhpnSource {
  year: NhpnYear;
  /** The NTAD archive. */
  url: string;
  member: { name: string; offset: number; compressed: number; inflated: number };
  /** The inflated member's sha256. */
  sha256: string;
  layout: NhpnLayout;
  /** The NHPN version as its metadata names it (the card's source line). */
  version: string;
  /** The NTAD release it shipped in. */
  ntad: number;
}

/** Every request's User-Agent: generic, the history mirror's. */
export const NHPN_USER_AGENT = HISTORY_USER_AGENT;

const NTL = "https://ntlrepository.blob.core.windows.net/lib/80000/80000/80085";
const DS6 = `${NTL}/NTAD_NHPN1.zip`;
const DS7 = `${NTL}/NTAD_NHPN2.zip`;

export const NHPN_SOURCES: readonly NhpnSource[] = [
  {
    year: 1995,
    url: DS6,
    member: {
      name: "NTAD1996_SHP_Final_NHPN_1995.zip",
      offset: 64_985_659,
      compressed: 30_661_363,
      inflated: 30_916_351,
    },
    sha256: "8845f093ff0cbf0a62fab27941c8d71a8c62c074e64a9c2c9ff3d27400c41257",
    layout: "t01",
    version: "NHPN Version 2.02",
    ntad: 1996,
  },
  {
    year: 1997,
    url: DS6,
    member: {
      name: "NTAD1997_SHP_Final_NHPN_1997.zip",
      offset: 95_647_084,
      compressed: 32_902_236,
      inflated: 33_407_385,
    },
    sha256: "0f29d28b8b8047b467b59d48b5655a402a7b8d12ed38364fe257c06262d14197",
    layout: "tl1",
    version: "NHPN Version 2.1",
    ntad: 1997,
  },
  {
    year: 1998,
    url: DS6,
    member: {
      name: "NTAD1999_SHP_Final_NHPN_1998.zip",
      offset: 172_150_973,
      compressed: 40_624_661,
      inflated: 40_841_908,
    },
    sha256: "0f18df7a53478abc160dec9e1f766746eb0af742296635b736a2a0cde5ca575d",
    layout: "tl1-line",
    version: "NHPN Version 2.2",
    ntad: 1999,
  },
  {
    year: 2004,
    url: DS7,
    member: {
      name: "NTAD2005_SHP_Final_NHPN_2004.zip",
      offset: 0,
      compressed: 51_156_345,
      inflated: 51_797_722,
    },
    sha256: "34dc3127a81bb64423a6f01e894b49ba3cdb38f3beffc7b1b5dec346ec515c6d",
    layout: "lin",
    version: "NHPN 2004.06",
    ntad: 2005,
  },
];

/** The source of a year. */
export function nhpnSource(year: NhpnYear): NhpnSource {
  const s = NHPN_SOURCES.find((x) => x.year === year);
  if (!s) throw new Error(`nhpn: no source for ${String(year)}`);
  return s;
}

/** A year's member below the mirror root: nhpn/<year>/<member name>. */
export function nhpnMirrorPath(s: NhpnSource): string {
  return `nhpn/${String(s.year)}/${s.member.name}`;
}
