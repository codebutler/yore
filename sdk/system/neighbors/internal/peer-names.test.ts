import { describe, expect, test } from "bun:test";
import { buildNameIndex, listingPeers, uniqueFolderName } from "./peer-names.ts";

describe("listingPeers", () => {
  test("returns roster alone when self is null", () => {
    const roster = [{ hostname: "Alice", pubkey: "aa" }];
    expect(listingPeers(roster, null)).toEqual(roster);
  });

  test("puts self first and drops a duplicate pubkey from roster", () => {
    const self = { hostname: "Me", pubkey: "me01" };
    const roster = [
      { hostname: "Alice", pubkey: "aa" },
      { hostname: "Ghost", pubkey: "me01" },
    ];
    expect(listingPeers(roster, self)).toEqual([self, { hostname: "Alice", pubkey: "aa" }]);
  });
});

describe("uniqueFolderName + buildNameIndex with self", () => {
  test("keeps plain hostname when no collision", () => {
    const self = { hostname: "Me-ab12", pubkey: "me01" };
    expect(uniqueFolderName(self, [])).toBe("Me-ab12");
  });

  test("suffixes later colliding hostnames by short pubkey", () => {
    // First placement keeps the plain hostname; only subsequent collisions
    // get a ·<short-pubkey> suffix (stable pubkey order).
    const a = { hostname: "Twin", pubkey: "aaaa" };
    const b = { hostname: "Twin", pubkey: "bbbb" };
    const idx = buildNameIndex([a, b]);
    expect([...idx.keys()].sort()).toEqual(["Twin", "Twin·bbbb"]);
    expect(idx.get("Twin")?.pubkey).toBe("aaaa");
  });

  test("listingPeers + buildNameIndex resolve self folder name", () => {
    const self = { hostname: "Twin", pubkey: "cccc" };
    const roster = [{ hostname: "Twin", pubkey: "aaaa" }];
    const idx = buildNameIndex(listingPeers(roster, self));
    // pubkey order: aaaa first (plain), cccc second (suffixed)
    expect(idx.get("Twin")?.pubkey).toBe("aaaa");
    expect(idx.get("Twin·cccc")?.pubkey).toBe("cccc");
  });
});
