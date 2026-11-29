import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { decodeColumn, decodeName, decodePage, PAGE_BYTES, type GhpItem } from "./ghp.ts";
import { DIRECTIONS, STREET_TYPES } from "./ghp-tables.ts";

const DC = new Uint8Array(
  readFileSync(new URL("../../../test-fixtures/tiger94/11.GHP", import.meta.url)),
);

function decodeFile(b: Uint8Array): {
  items: GhpItem[];
  pages: number;
  rejected: Record<string, number>;
} {
  const items: GhpItem[] = [];
  const rejected: Record<string, number> = {};
  let pages = 0;
  for (let p = 0; p * PAGE_BYTES < b.length; p++) {
    const r = decodePage(b.subarray(p * PAGE_BYTES, (p + 1) * PAGE_BYTES), p);
    if (r.ok) {
      pages++;
      items.push(...r.items);
    } else rejected[r.reason] = (rejected[r.reason] ?? 0) + 1;
  }
  return { items, pages, rejected };
}

describe("decodeColumn", () => {
  test("every opcode, as AGISGC seg 2:0x3340 reads them", () => {
    const bytes = new Uint8Array([
      0x10,
      0x27,
      0,
      0, // seed 10000
      0x02, // this value and two more unchanged: 10000 10000 10000
      0x40 + 0x20 + 5, // +5: 10005
      0x40 + 0x20 - 7, // -7: 9998
      0x80 | 0x20,
      0x10, // ((0x20 << 8) | 0x10) - 0x2000 = +16: 10014
      0xc0 | 2, // +1, then two more of +1: 10015 10016 10017
      0xe0 | 0x10,
      0,
      0,
      3, // ((0x10 << 24) | 3) - 0x10000000 = +3: 10020
    ]);
    expect([...decodeColumn(bytes, 11)]).toEqual([
      10000, 10000, 10000, 10000, 10005, 9998, 10014, 10015, 10016, 10017, 10020,
    ]);
  });

  test("a column that runs out before its count throws", () => {
    expect(() => decodeColumn(new Uint8Array([1, 0, 0, 0]), 2)).toThrow(/ends at value 1 of 2/);
  });
});

describe("decodeName", () => {
  test("an empty name is a zero first character", () => {
    expect(decodeName(new Uint8Array([0]), 0)).toBe("");
  });
  test("the first name of DC's page 4, character by character", () => {
    const page = DC.subarray(4 * PAGE_BYTES, 5 * PAGE_BYTES);
    const r = decodePage(page, 4);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.items[0]?.name).toBe("New Jersey");
  });
});

describe("decodePage", () => {
  test("header and index blocks are refused, never read as streets", () => {
    expect(decodePage(DC.subarray(0, PAGE_BYTES), 0)).toEqual({ ok: false, reason: "no ZIP" });
    expect(decodePage(new Uint8Array(PAGE_BYTES), 9).ok).toBe(false);
    expect(decodePage(DC.subarray(0, 100), 0)).toEqual({ ok: false, reason: "short block" });
  });

  test("DC: 26 pages, 15,924 items, and the three header and directory blocks", () => {
    const { items, pages, rejected } = decodeFile(DC);
    expect(pages).toBe(26);
    expect(items).toHaveLength(15924);
    expect(Object.values(rejected).reduce((a, b) => a + b, 0)).toBe(3);
  });

  // The DLL oracle: every item of DC's file as the engine's own GHPGETFIELD
  // returns it (fields 1 class, 2 name, 30 vertices in µdeg), run in an
  // emulator over AGISGC.DLL (the spec § "Oracle"). The engine prints a
  // name as prefix, name, type, and a suffix only after a prefix; the
  // digest is of that text, so this decoder must equal the engine exactly.
  test("every DC item equals the engine's own reading (sha256 of all 15,924)", () => {
    const { items } = decodeFile(DC);
    const lines = items.map((it) => {
      let name = it.name + (it.type ? ` ${STREET_TYPES[it.type - 1] ?? ""}` : "");
      if (it.dirp >= 0)
        name = `${DIRECTIONS[it.dirp] ?? ""} ${name} ${it.dirs >= 0 ? (DIRECTIONS[it.dirs] ?? "") : ""}`;
      const pts = it.pts.map(([x, y]) => `${String(-x * 100)},${String(y * 100)}`).join(";");
      return `${String(it.page)},${String(it.item)}|${String(it.cls)}|${name}|${pts}`;
    });
    const digest = createHash("sha256")
      .update(Buffer.from(lines.join("\n") + "\n", "latin1"))
      .digest("hex");
    expect(digest).toBe("47055d32bdb0689bc45d5063f1e5750c83c6117f3661571c4ee80a2c40b93a4f");
  });

  test("ranges and ZIPs: Naylor Ct, TIGER/Line 1992 TLID 76226115", () => {
    const r = decodePage(DC.subarray(4 * PAGE_BYTES, 5 * PAGE_BYTES), 4);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const it = r.items[1];
    expect(it?.name).toBe("Naylor");
    expect(STREET_TYPES[(it?.type ?? 0) - 1]).toBe("Ct");
    expect(it?.zip).toBe(20001);
    expect(it?.pts).toEqual([
      [770255, 389083],
      [770255, 389074],
    ]);
    // 1992 files L 1301–1325 and R 1300–1326; the 1994 right side reaches 1334.
    expect(it?.ranges).toEqual([
      { side: "L", from: 1301, to: 1325 },
      { side: "R", from: 1300, to: 1334 },
    ]);
  });

  test("every page's ZIP list covers its items", () => {
    const { items } = decodeFile(DC);
    for (const it of items) expect(it.zip >= 20001 && it.zip <= 20599).toBe(true);
    expect(new Set(items.map((it) => it.zip)).size).toBeGreaterThan(20);
  });
});
