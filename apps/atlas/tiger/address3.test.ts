// address3.ts: the v3 address shard round-trips its entries and refuses foreign bytes.

import { describe, expect, test } from "bun:test";
import { deflateRawSync } from "node:zlib";
import { addressEntries } from "../../../scripts/atlas/tiger/buckets.ts";
import { assembleCounty } from "../../../scripts/atlas/tiger/county.ts";
import { ctFiles } from "../../../scripts/atlas/tiger/fixture.ts";
import { atIndex } from "../must.ts";
import {
  AddressShard3Builder,
  openAddressShard,
  type AddressPosting,
  type PostingRange,
} from "./address3.ts";
import { entryJson, type AddressEntry } from "./format.ts";

const deflate = (b: Uint8Array): Uint8Array => new Uint8Array(deflateRawSync(b));
const blobOf = (b: Uint8Array): Blob => new Blob([b as BlobPart]);
const home = (id: number): [number, number] => [id % 7, -(id % 5)];

async function rejects(p: Promise<unknown>, re: RegExp): Promise<void> {
  let err: unknown = null;
  try {
    await p;
  } catch (e) {
    err = e;
  }
  expect(err).toBeInstanceOf(Error);
  expect(err instanceof Error ? err.message : "").toMatch(re);
}

const range = (over: Partial<PostingRange> = {}): PostingRange => ({
  from: 1,
  to: 99,
  imputed: false,
  zip: "06417",
  place: "15350",
  cousub: "",
  ...over,
});
function posting(over: Partial<AddressPosting> = {}): AddressPosting {
  return {
    core: "MAIN",
    dirp: "",
    type: "ST",
    dirs: "",
    chainId: 10,
    L: [range()],
    R: [],
    ...over,
  };
}
function expected(p: AddressPosting): AddressEntry[] {
  return (["L", "R"] as const).flatMap((side) =>
    p[side].map((r) => ({
      core: p.core,
      dirp: p.dirp,
      type: p.type,
      dirs: p.dirs,
      side,
      ...r,
      tlid: p.chainId,
      tile: home(p.chainId),
    })),
  );
}
const sortJson = (es: AddressEntry[]): AddressEntry[] =>
  es
    .map((e) => ({ e, j: JSON.stringify(entryJson(e)) }))
    .sort((a, b) => (a.j < b.j ? -1 : a.j > b.j ? 1 : 0))
    .map((x) => x.e);

function build(ps: AddressPosting[]): Uint8Array {
  const b = new AddressShard3Builder();
  for (const p of ps) b.add(p);
  return b.finish(deflate);
}

/** Entries filed as postings: one per (core, chain, name variant). */
function toPostings(entries: AddressEntry[]): AddressPosting[] {
  const by = new Map<string, AddressPosting>();
  for (const e of entries) {
    const k = `${e.core}|${String(e.tlid)}|${e.dirp}|${e.type}|${e.dirs}`;
    let p = by.get(k);
    if (!p) {
      p = { core: e.core, dirp: e.dirp, type: e.type, dirs: e.dirs, chainId: e.tlid, L: [], R: [] };
      by.set(k, p);
    }
    p[e.side].push({
      from: e.from,
      to: e.to,
      imputed: e.imputed,
      zip: e.zip,
      place: e.place,
      cousub: e.cousub,
    });
  }
  return [...by.values()];
}

describe("address shard v3", () => {
  test("every Middlesex 2006 entry comes back, field for field, via lookup of each core", async () => {
    const chains = assembleCounty(ctFiles(2006), 2006, "09", "007").chains;
    const entries = chains.flatMap((c) => addressEntries(c, "09", 0.05).map((x) => x.entry));
    expect(entries.length).toBeGreaterThan(100);
    const bytes = build(toPostings(entries));
    expect(new TextDecoder().decode(bytes.subarray(0, 4))).toBe("ATA3");
    const shard = await openAddressShard(blobOf(bytes), home);
    const cores = new Set(entries.map((e) => e.core));
    for (const core of cores) {
      const want = sortJson(
        entries.filter((e) => e.core === core).map((e) => ({ ...e, tile: home(e.tlid) })),
      );
      expect(await shard.lookup(core)).toEqual(want);
    }
  });

  test("scan gives every entry once, block by block", async () => {
    const chains = assembleCounty(ctFiles(2006), 2006, "09", "007").chains;
    const entries = chains.flatMap((c) => addressEntries(c, "09", 0.05).map((x) => x.entry));
    const shard = await openAddressShard(blobOf(build(toPostings(entries))), home);
    const seen: unknown[] = [];
    await shard.scan?.((e) => seen.push(e));
    const want = sortJson(entries.map((e) => ({ ...e, tile: home(e.tlid) })));
    expect(sortJson(seen as typeof want)).toEqual(want);
  }, 30000);

  test("a descending range, a one-number range and a side with three ranges round-trip", async () => {
    const p = posting({
      L: [
        range({ from: 90, to: 10 }),
        range({ from: 5, to: 5, imputed: true }),
        range({ from: 100, to: 0, zip: "06480", place: "99999", cousub: "123" }),
      ],
      R: [range({ from: 0, to: 0 })],
    });
    const shard = await openAddressShard(blobOf(build([p])), home);
    expect(await shard.lookup("MAIN")).toEqual(sortJson(expected(p)));
  });

  test("a core spread over three blocks is found whole", async () => {
    const ps = Array.from({ length: 4000 }, (_, i) =>
      posting({ chainId: 1000 + i * 3, L: [range({ from: i, to: i + 1 })] }),
    );
    ps.push(posting({ core: "ABBEY", chainId: 1 }), posting({ core: "ZED", chainId: 2 }));
    const bytes = build(ps);
    const blocks = new DataView(bytes.buffer, bytes.byteOffset).getUint32(12, true);
    expect(blocks).toBeGreaterThanOrEqual(3);
    const shard = await openAddressShard(blobOf(bytes), home);
    expect(await shard.lookup("MAIN")).toEqual(
      sortJson(ps.filter((p) => p.core === "MAIN").flatMap(expected)),
    );
    expect((await shard.lookup("ABBEY")).length).toBe(1);
    expect((await shard.lookup("ZED")).length).toBe(1);
  });

  test("imputed per side, mixed within a side, and zip/place carried across a street's postings round-trip", async () => {
    const ps = [
      // Every left range imputed, the right not.
      posting({
        chainId: 1,
        L: [range({ imputed: true }), range({ from: 200, to: 298, imputed: true })],
        R: [range({ from: 2, to: 98 })],
      }),
      // Only the right side, imputed.
      posting({ chainId: 2, L: [], R: [range({ imputed: true })] }),
      // A side whose ranges differ in imputed (per-range flags).
      posting({
        chainId: 3,
        L: [range({ imputed: true }), range({ from: 300, to: 398, zip: "06480" })],
        R: [range({ imputed: true, place: "11111", cousub: "7" })],
      }),
      // Same zip and place as the posting before it: carried, nothing written.
      posting({ chainId: 4, L: [range({ place: "11111", cousub: "7" })] }),
      // Back to the first zip and place, then a new street that starts again.
      posting({ chainId: 5, R: [range()] }),
      posting({ core: "OAK", chainId: 1, L: [range({ zip: "06480" })] }),
      posting({ core: "OAK", chainId: 2, L: [range({ zip: "06480" })] }),
    ];
    const shard = await openAddressShard(blobOf(build(ps)), home);
    for (const core of ["MAIN", "OAK"])
      expect(await shard.lookup(core)).toEqual(
        sortJson(ps.filter((p) => p.core === core).flatMap(expected)),
      );
  });

  test("a street spread over blocks restarts its carried zip and place in each block", async () => {
    const zips = ["06417", "06480", "06457"];
    const ps = Array.from({ length: 4000 }, (_, i) =>
      posting({
        chainId: 1000 + i,
        L: [range({ from: i, to: i + 1, zip: atIndex(zips, Math.floor(i / 700) % 3) })],
        R: i % 5 === 0 ? [range({ imputed: true, place: String(i % 3) })] : [],
      }),
    );
    const bytes = build(ps);
    expect(new DataView(bytes.buffer, bytes.byteOffset).getUint32(12, true)).toBeGreaterThan(2);
    const shard = await openAddressShard(blobOf(bytes), home);
    expect(await shard.lookup("MAIN")).toEqual(sortJson(ps.flatMap(expected)));
  });

  test("the same postings in any order give the same bytes", () => {
    const ps = [
      posting({ chainId: 5 }),
      posting({ chainId: 3, core: "OAK" }),
      posting({ chainId: 5, dirp: "N" }),
      posting({ chainId: 4, R: [range({ zip: "06480" })], L: [] }),
    ];
    expect(build(ps.slice().reverse())).toEqual(build(ps));
  });

  test("an absent core gives []", async () => {
    const shard = await openAddressShard(
      blobOf(build([posting(), posting({ core: "OAK" })])),
      home,
    );
    expect(await shard.lookup("ELM")).toEqual([]);
    expect(await shard.lookup("")).toEqual([]);
    expect(await shard.lookup("ZZZ")).toEqual([]);
  });

  test("cores() lists every core, sorted, synchronously, including cores spread over blocks", async () => {
    const ps = Array.from({ length: 3000 }, (_, i) =>
      posting({ core: `S${String(i % 700).padStart(4, "0")}`, chainId: i }),
    );
    const bytes = build(ps);
    expect(new DataView(bytes.buffer, bytes.byteOffset).getUint32(12, true)).toBeGreaterThan(2);
    const shard = await openAddressShard(blobOf(bytes), home);
    const want = [...new Set(ps.map((p) => p.core))].sort();
    expect(shard.cores()).toEqual(want);
    for (const c of want.filter((_, i) => i % 50 === 0))
      expect((await shard.lookup(c)).length).toBe(ps.filter((p) => p.core === c).length);
    expect((await openAddressShard(blobOf(build([])), home)).cores()).toEqual([]);
  });

  test("an empty shard opens and answers []", async () => {
    const shard = await openAddressShard(blobOf(build([])), home);
    expect(await shard.lookup("MAIN")).toEqual([]);
  });

  test("count is the number of ranges", () => {
    const b = new AddressShard3Builder();
    b.add(posting({ L: [range(), range()], R: [range()] }));
    expect(b.count).toBe(3);
  });

  test("the encoder rejects what the decoder rejects", () => {
    const b = new AddressShard3Builder();
    expect(() => {
      b.add(posting({ L: [], R: [] }));
    }).toThrow(/no range/);
    expect(() => {
      b.add(posting({ L: [range({ from: -1 })] }));
    }).toThrow(/range from/);
    expect(() => {
      b.add(posting({ L: [range({ to: 1.5 })] }));
    }).toThrow(/range to/);
    expect(() => {
      b.add(posting({ chainId: -1 }));
    }).toThrow(/chain id/);
  });

  describe("foreign bytes", () => {
    const good = build([posting(), posting({ core: "OAK" })]);

    test("an unknown codec byte throws, naming the file", async () => {
      const bad = good.slice();
      bad[8] = 7;
      await rejects(openAddressShard(blobOf(bad), home), /address shard.*codec 7/);
    });

    test("a v2 file given to the v3 reader throws", async () => {
      const bad = good.slice();
      bad[4] = 2;
      await rejects(openAddressShard(blobOf(bad), home), /address shard.*version 2/);
    });

    test("an unknown magic throws", async () => {
      const bad = good.slice();
      bad[3] = 0x39;
      await rejects(openAddressShard(blobOf(bad), home), /address shard.*magic/);
    });

    test("a file shorter than its directory says is truncated, not empty", async () => {
      await rejects(
        openAddressShard(blobOf(good.subarray(0, good.length - 4)), home),
        /address shard/,
      );
      await rejects(openAddressShard(blobOf(good.subarray(0, 10)), home), /address shard/);
    });

    test("trailing bytes past the last block throw", async () => {
      const bad = new Uint8Array(good.length + 1);
      bad.set(good);
      await rejects(openAddressShard(blobOf(bad), home), /address shard.*file is/);
    });

    test("a truncated block throws naming the core", async () => {
      // The builder deflates its one block first; that call loses its last bytes.
      let calls = 0;
      const clipped = (b: Uint8Array): Uint8Array =>
        deflate(calls++ === 0 ? b.subarray(0, b.length - 2) : b);
      const b = new AddressShard3Builder();
      b.add(posting());
      const shard = await openAddressShard(blobOf(b.finish(clipped)), home);
      await rejects(shard.lookup("MAIN"), /address shard: MAIN block 0/);
    });

    test("a corrupt deflate stream throws naming the core", async () => {
      const bad = good.slice();
      for (let i = bad.length - 6; i < bad.length; i++) bad[i] = atIndex(bad, i) ^ 0xff;
      const shard = await openAddressShard(blobOf(bad), home);
      await rejects(shard.lookup("OAK"), /address shard: OAK block/);
    });

    test("posting and range flags the encoder never writes are refused, naming the core", async () => {
      // MAIN's zip is not dictionary entry 0 (ZED's is), so its one range
      // writes a change code. The one block, inflated: groups 2, shared 0,
      // suffix 4 "MAIN", count 1, chain 10, then the posting flags at byte 9;
      // variant 0, from 1, to + 98 (two bytes), then the range code at byte 14.
      const ps = [posting({ L: [range({ zip: "06480" })] }), posting({ core: "ZED" })];
      const shardWith = async (at: number, value: number) => {
        let calls = 0;
        const b = new AddressShard3Builder();
        for (const p of ps) b.add(p);
        const bytes = b.finish((x) => {
          if (calls++ === 0) {
            const y = x.slice();
            y[at] = value;
            return deflate(y);
          }
          return deflate(x);
        });
        return openAddressShard(blobOf(bytes), home);
      };
      // Sanity: the bytes are where the comment says.
      const inflated: Uint8Array[] = [];
      const probe = new AddressShard3Builder();
      for (const p of ps) probe.add(p);
      probe.finish((x) => {
        inflated.push(x);
        return deflate(x);
      });
      const block = atIndex(inflated, 0);
      expect(atIndex(block, 9)).toBe(1); // left present, a change follows
      expect(atIndex(block, 14)).toBe(2); // zip id follows
      for (const flags of [
        1 | 32, // right imputed, no right side
        2 | 16, // left imputed, no left side
        1 | 128 | 64, // per-range flags with "nothing changes"
        1 | 128 | 16, // per-range flags with a side's imputed bit
        0, // no side
      ])
        await rejects(
          (await shardWith(9, flags)).lookup("MAIN"),
          /address shard: MAIN block 0: bad posting flags/,
        );
      // A range code with the imputed bit, outside per-range mode.
      await rejects(
        (await shardWith(14, 1 | 2)).lookup("MAIN"),
        /address shard: MAIN block 0: bad range flags 3/,
      );
    });

    test("a corrupt core list is refused at open, naming it", async () => {
      // Deflate calls: the block, three dictionaries, then the core list (last).
      let calls = 0;
      const b = new AddressShard3Builder();
      b.add(posting());
      const bad = b.finish((x) => deflate(++calls === 5 ? x.subarray(0, x.length - 1) : x));
      await rejects(openAddressShard(blobOf(bad), home), /address shard: core list/);
    });
  });
});
