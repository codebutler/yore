import { describe, expect, test } from "bun:test";
import {
  BlockCache,
  bytesSource,
  encodeStreetIndex,
  openStreetIndex,
  type ByteSource,
  type StreetIndexRows,
  type StreetRow,
} from "./street-index.ts";

/** Rows: `n` streets per core over the cores given, sorted. */
function rows(cores: string[], n: number): StreetIndexRows {
  const list = cores.flatMap((c) => Array.from({ length: n }, (_, i) => ({ c, i })));
  return {
    state: "09",
    towns: ["Clinton", "Groton"],
    zips: ["06413", "06355"],
    variants: [
      ["", "RD", ""],
      ["N", "ST", ""],
    ],
    rows: list.length,
    core: (r) => list[r]?.c ?? "",
    variant: (r) => (list[r]?.i ?? 0) % 2,
    town: (r) => (list[r]?.i ?? 0) % 2,
    zip: (r) => (list[r]?.i ?? 0) % 2,
    lon: (r) => -72_530_000 + r,
    lat: (r) => 41_280_000 - r,
    lo: (r) => r,
    hi: (r) => r + 100,
  };
}

/** A source that counts the blocks read. */
function counted(bytes: Uint8Array): ByteSource & { reads: number[] } {
  const reads: number[] = [];
  return {
    size: bytes.length,
    reads,
    read(offset, length) {
      reads.push(offset);
      return Promise.resolve(bytes.subarray(offset, offset + length));
    },
  };
}

async function all(src: ByteSource, core: string, prefix: boolean): Promise<StreetRow[]> {
  const idx = await openStreetIndex(src, new BlockCache(1 << 20));
  const out: StreetRow[] = [];
  await idx.scan(core, prefix, (r) => out.push(r));
  return out;
}

describe("street index file (ATS1)", () => {
  const cores = ["ADAMS", "COW HILL", "COWLES", "ELM", "MAIN", "MAPLE", "ZION"];
  const x = rows(cores, 40);
  const bytes = encodeStreetIndex(x, 512);

  test("every row comes back, with its fields", async () => {
    const got = await all(bytesSource(bytes), "", true);
    expect(got.length).toBe(x.rows);
    expect(got[0]).toEqual({
      core: "ADAMS",
      variant: ["", "RD", ""],
      town: "Clinton",
      zip: "06413",
      lon: -72.53,
      lat: 41.28,
      lo: 0,
      hi: 100,
    });
    expect(got.map((r) => r.core)).toEqual(
      cores.flatMap((c) => Array.from({ length: 40 }, () => c)),
    );
  });

  test("a prefix reads only the blocks it spans; a core over several blocks is whole", async () => {
    const src = counted(bytes);
    const idx = await openStreetIndex(src, new BlockCache(1 << 20));
    expect(idx.blocks).toBeGreaterThan(cores.length);
    const before = src.reads.length;
    const cow: StreetRow[] = [];
    await idx.scan("COW", true, (r) => cow.push(r));
    expect(cow.length).toBe(80);
    expect(new Set(cow.map((r) => r.core))).toEqual(new Set(["COW HILL", "COWLES"]));
    const read = src.reads.length - before;
    expect(read).toBeLessThan(idx.blocks / 2);
    const exact: StreetRow[] = [];
    await idx.scan("MAIN", false, (r) => exact.push(r));
    expect(exact.length).toBe(40);
    expect(exact.every((r) => r.core === "MAIN")).toBe(true);
    expect((await all(bytesSource(bytes), "NOPE", true)).length).toBe(0);
  });

  test("blocks read again come from the cache, which keeps to its size", async () => {
    const src = counted(bytes);
    const cache = new BlockCache(1024);
    const idx = await openStreetIndex(src, cache);
    await idx.scan("MAIN", false, () => undefined);
    const n = src.reads.length;
    await idx.scan("MAIN", false, () => undefined);
    expect(src.reads.length).toBe(n);
    await idx.scan("", true, () => undefined);
    expect(cache.bytes).toBeLessThanOrEqual(1024);
  });

  test("a file cut short, or not ATS1, is refused", async () => {
    const failure = (src: ByteSource): Promise<string> =>
      openStreetIndex(src, new BlockCache(1)).then(
        () => "opened",
        (e: unknown) => String(e),
      );
    expect(await failure(bytesSource(bytes.subarray(0, bytes.length - 1)))).toMatch(/cut short/);
    const noHeader = bytes.slice();
    noHeader.fill(0, 0, 40);
    expect(await failure(bytesSource(noHeader))).toMatch(/not an ATS1/);
  });

  test("the bytes are the same every build", () => {
    expect(encodeStreetIndex(rows(cores, 40), 512)).toEqual(bytes);
  });
});
