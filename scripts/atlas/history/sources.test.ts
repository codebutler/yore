import { describe, expect, test } from "bun:test";
import { deflateRawSync } from "node:zlib";
import {
  HISTORY_SOURCES,
  HISTORY_USER_AGENT,
  expectedBytes,
  extractMember,
  fetchUrl,
  finalUrlAllowed,
  memberRange,
  mirrorPath,
  refuseHtml,
} from "./sources.ts";

const VU = "https://cdn.vanderbilt.edu/t2-my/my-prd/wp-content/uploads/sites/133";
const NBER = "https://data.nber.org/transportation/HighwayData/data";

describe("HISTORY_SOURCES", () => {
  test("the plan's 12 sources, URLs and bytes", () => {
    const table = Object.fromEntries(HISTORY_SOURCES.map((s) => [s.id, [s.url, s.bytes]]));
    expect(table).toEqual({
      "atack-rail": [`${VU}/2024/09/RR1826-1911Modified103123.zip`, 16_333_253],
      "atack-canals": [`${VU}/2017/03/19thC_Canals_March2017.zip`, 955_228],
      "atack-steamboat": [
        `${VU}/2016/02/SteamboatNavigatedRiverContigUSAprojection.zip`,
        4_801_640,
      ],
      "newberry-us": [
        "https://publications.newberry.org/ahcb/downloads/gis/US_AtlasHCB_Counties_Gen001.zip",
        53_391_588,
      ],
      "newberry-ct": [
        "https://publications.newberry.org/ahcb/downloads/gis/CT_AtlasHCB.zip",
        2_148_825,
      ],
      "gnis-hist": [
        "https://prd-tnm.s3.amazonaws.com/StagedProducts/GeographicNames/Archive/TopicalGazetteers/HIST_FEATURES.zip",
        5_106_950,
      ],
      "gnis-desc": [
        "https://prd-tnm.s3.amazonaws.com/StagedProducts/GeographicNames/Topical/FeatureDescriptionHistory_National_Text.zip",
        null,
      ],
      "nhpn-ds6": [
        "https://ntlrepository.blob.core.windows.net/lib/80000/80000/80085/NTAD_NHPN1.zip",
        436_825_971,
      ],
      "nber-roads1": [`${NBER}/roads1_final.csv`, 456_965],
      "nber-roads2": [`${NBER}/roads2_final.csv`, 456_929],
      "nber-roads3": [`${NBER}/roads3_final.csv`, 31_603],
      "nber-routelog": [`${NBER}/routelog.csv`, 13_233],
    });
    expect(HISTORY_SOURCES).toHaveLength(12);
  });

  test("every URL is https, and NBER's live under HighwayData", () => {
    for (const s of HISTORY_SOURCES) {
      expect(new URL(s.url).protocol).toBe("https:");
      if (s.id.startsWith("nber-"))
        expect(s.url.startsWith("https://data.nber.org/transportation/HighwayData/")).toBe(true);
    }
  });

  test("NBER is fetched from its Wayback captures, never from data.nber.org", () => {
    for (const s of HISTORY_SOURCES) {
      const u = fetchUrl(s);
      if (s.id.startsWith("nber-")) {
        expect(s.wayback).toMatch(/^\d{14}$/);
        expect(u).toBe(`https://web.archive.org/web/${s.wayback ?? ""}id_/${s.url}`);
        expect(new URL(u).host).toBe("web.archive.org");
      } else {
        expect(s.wayback).toBeUndefined();
        expect(u).toBe(s.url);
      }
    }
    expect(HISTORY_USER_AGENT).not.toMatch(/census|tiger/i);
  });

  test("NHPN reads one member by range; its mirrored file is the inflated member", () => {
    const nhpn = HISTORY_SOURCES.find((s) => s.id === "nhpn-ds6");
    if (!nhpn?.member) throw new Error("nhpn-ds6 has no member");
    expect(nhpn.member).toEqual({
      name: "NTAD1996_SHP_Final_NHPN_1995.zip",
      offset: 64_985_659,
      compressed: 30_661_363,
      inflated: 30_916_351,
    });
    expect(memberRange(nhpn.member)).toBe("64985659-95651118");
    expect(mirrorPath(nhpn)).toBe("history/nhpn-ds6/NTAD1996_SHP_Final_NHPN_1995.zip");
    expect(expectedBytes(nhpn)).toBe(30_916_351);
    const rail = HISTORY_SOURCES.find((s) => s.id === "atack-rail");
    if (!rail) throw new Error("no atack-rail");
    expect(mirrorPath(rail)).toBe("history/atack-rail/RR1826-1911Modified103123.zip");
  });
});

function localHeader(name: string, data: Uint8Array, method: number, extra = 0): Uint8Array {
  const n = new TextEncoder().encode(name);
  const out = new Uint8Array(30 + n.length + extra + data.length + 100);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x04034b50, true);
  dv.setUint16(8, method, true);
  dv.setUint16(26, n.length, true);
  dv.setUint16(28, extra, true);
  out.set(n, 30);
  out.set(data, 30 + n.length + extra);
  return out;
}

describe("extractMember", () => {
  const payload = new TextEncoder().encode("PK fake inner zip ".repeat(200));
  const deflated = deflateRawSync(payload);
  const member = {
    name: "NTAD1996_SHP_Final_NHPN_1995.zip",
    offset: 64_985_659,
    compressed: deflated.length,
    inflated: payload.length,
  };

  test("returns the inflated payload (with an extra field skipped)", () => {
    expect(extractMember(localHeader(member.name, deflated, 8), member, "nhpn")).toEqual(payload);
    expect(extractMember(localHeader(member.name, deflated, 8, 7), member, "nhpn")).toEqual(
      payload,
    );
  });
  test("wrong magic throws", () => {
    const bad = localHeader(member.name, deflated, 8);
    bad[0] = 0x51;
    expect(() => extractMember(bad, member, "nhpn")).toThrow(/not a local file header/);
  });
  test("a name mismatch throws", () => {
    expect(() =>
      extractMember(localHeader("NTAD1995_SHP_Final_NHPNV2.zip", deflated, 8), member, "nhpn"),
    ).toThrow(/expected NTAD1996_SHP_Final_NHPN_1995\.zip/);
  });
  test("a short read, an unknown method or a wrong inflated size throws", () => {
    expect(() =>
      extractMember(localHeader(member.name, deflated, 8), { ...member, compressed: 99_999 }, "n"),
    ).toThrow(/needs 99999/);
    expect(() => extractMember(localHeader(member.name, deflated, 12), member, "n")).toThrow(
      /compression method 12/,
    );
    expect(() =>
      extractMember(localHeader(member.name, deflated, 8), { ...member, inflated: 5 }, "n"),
    ).toThrow(/expected 5/);
  });
});

describe("refuseHtml", () => {
  const bytes = (s: string) => new TextEncoder().encode(s);
  test("throws on HTML bodies, naming the source", () => {
    expect(() => {
      refuseHtml(bytes("<H2> Prevent Bots</H2>"), "nber-roads1");
    }).toThrow(/nber-roads1: the body is HTML/);
    expect(() => {
      refuseHtml(bytes("<!DOCTYPE html><html>"), "x");
    }).toThrow(/HTML/);
    expect(() => {
      refuseHtml(bytes("  \r\n\t<html><body>"), "x");
    }).toThrow(/HTML/);
  });
  test("passes a ZIP and a CSV", () => {
    refuseHtml(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0]), "zip");
    refuseHtml(bytes("statenm,intst,mpost\n"), "csv");
  });
});

describe("finalUrlAllowed", () => {
  const wb = "https://web.archive.org/web/20200101000000id_/https://data.nber.org/x.zip";
  test("the same host, over https, is kept (a Wayback capture may move)", () => {
    expect(
      finalUrlAllowed(
        wb,
        "https://web.archive.org/web/20200102000000id_/https://data.nber.org/x.zip",
      ),
    ).toBe(true);
  });
  test("a redirect to another host, or to http, is refused", () => {
    expect(finalUrlAllowed(wb, "https://data.nber.org/x.zip")).toBe(false);
    expect(finalUrlAllowed(wb, "http://web.archive.org/x")).toBe(false);
    expect(finalUrlAllowed(wb, "not a url")).toBe(false);
  });
  test("no NBER source is ever requested from data.nber.org itself", () => {
    for (const s of HISTORY_SOURCES.filter((x) => new URL(x.url).host === "data.nber.org"))
      expect(new URL(fetchUrl(s)).host).toBe("web.archive.org");
  });
});
