import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { formerPlaces } from "./gnis.ts";

const read = (n: string) =>
  new TextDecoder("utf-8", { ignoreBOM: true }).decode(
    gunzipSync(readFileSync(`test-fixtures/atlas-history/ct/${n}`)),
  );
const hist = read("gnis-hist.txt.gz");
const desc = read("gnis-desc.txt.gz");

describe("GNIS former places (CT clip)", () => {
  const r = formerPlaces(hist, desc);
  test("counts rows, rows without coordinates and places", () => {
    expect(r.rows).toBe(1196);
    expect(r.noCoords).toBe(863);
    expect(r.places.length).toBe(333);
  });
  test("feature 1923651", () => {
    expect(r.places.find((p) => p.id === 1923651)).toMatchObject({
      name: "American LIterary Scientific and Military Academy (historical)",
      cls: "School",
      state: "CT",
      county: "Middlesex",
      lon: -72.655649,
      lat: 41.5559319,
    });
  });
  test("described equals the fixture desc rows with text", () => {
    const rows = desc
      .replace(/^﻿/, "")
      .split(/\r?\n/)
      .slice(1)
      .filter(Boolean)
      .map((l) => l.split("|"));
    expect(r.described).toBe(rows.filter((f) => (f[1] ?? "").trim() || (f[2] ?? "").trim()).length);
    expect(r.described).toBeGreaterThan(0);
  });
  const one = () =>
    `${hist.split("\n")[0] ?? ""}\n${hist.split("\n").find((l) => l.startsWith("1923651|")) ?? ""}`;
  test("desc is description then history, joined by a space", () => {
    const both = formerPlaces(
      one(),
      "feature_id|description|history\n1923651|Near the green|Founded 1824\n",
    );
    expect(both.places[0]?.desc).toBe("Near the green Founded 1824");
    const single = formerPlaces(one(), "feature_id|description|history\n1923651||Founded 1824\n");
    expect(single.places[0]?.desc).toBe("Founded 1824");
    expect(r.places.find((p) => p.id === 1923651)?.desc).toBe(null);
  });
  test("works without the description file", () => {
    const n = formerPlaces(hist, null);
    expect(n.places.length).toBe(333);
    expect(n.described).toBe(0);
  });
  test("a header that is not the 2021 list throws", () => {
    expect(() => formerPlaces(hist.replace("FEATURE_CLASS", "CLASS"), null)).toThrow(
      /gnis: header/,
    );
  });
  test("a BOM is stripped", () => {
    expect(hist.charCodeAt(0)).toBe(0xfeff);
    expect(formerPlaces(hist.slice(1), null).rows).toBe(1196);
    expect(formerPlaces(hist, null).rows).toBe(1196);
  });
});
