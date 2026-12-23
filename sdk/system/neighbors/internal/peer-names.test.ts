import { describe, expect, test } from "bun:test";
import { buildNameIndex, ComputerNames, listingPeers, safeComputerName } from "./peer-names.ts";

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

describe("the name a computer is shown under", () => {
  const KEY = "abcd".repeat(16);

  test("the names people give their computers stay as they are", () => {
    for (const name of [
      "BASEMENT-PC-03",
      "Eric's Laptop",
      "Büro",
      "おばあちゃんのパソコン",
      "Mac OS 9",
      "Kitchen #2 (old)",
      "2nd PC",
      "localhost2",
    ])
      expect(safeComputerName(name, KEY)).toBe(name);
  });

  test("none reads as an address, a path, a number, a key or a name of Yore's", () => {
    for (const [announced, shown] of [
      ["10.0.2.1", "10-0-2-1"],
      ["local.yore.internal", "local-yore-internal"],
      ["10\uff0e0\uff0e2\uff0e1", "10-0-2-1"],
      ["::1", "--1"],
      ["../Home", "---Home"],
      ["My Mac v1.2", "My Mac v1-2"],
      ["167772673", "167772673·abcd"],
      ["0x0a000201", "0x0a000201·abcd"],
      ["ab".repeat(32), `${"ab".repeat(32)}·abcd`],
      ["LocalHost", "LocalHost·abcd"],
      ["local", "local·abcd"],
      ["local\u200b", "local·abcd"],
      ["gateway", "gateway·abcd"],
      [" \u202e ", "Computer·abcd"],
    ] as const)
      expect(safeComputerName(announced, KEY)).toBe(shown);
    expect(safeComputerName("x".repeat(500), KEY)).toHaveLength(64);
  });

  test("the first to announce a name keeps it, whatever the others' keys are", () => {
    const names = new ComputerNames();
    expect(names.label("OLD-PC", "bbbb")).toBe("OLD-PC");
    expect(names.label("NEW-PC", "aaaa")).toBe("NEW-PC");
    // The other computer renames itself.
    expect(names.label("old-pc", "aaaa")).toBe("old-pc·aaaa");
    // The first goes by another name for a while, or is away, and comes back.
    expect(names.label("Something else", "bbbb")).toBe("Something else");
    expect(names.label("OLD-PC", "aaaa")).toBe("OLD-PC·aaaa");
    expect(names.label("OLD-PC", "bbbb")).toBe("OLD-PC");
  });

  test("a name with a key behind it cannot be announced by another computer", () => {
    const names = new ComputerNames();
    names.label("PC", "1111".repeat(16));
    expect(names.label("PC", "2222".repeat(16))).toBe("PC·2222");
    expect(names.label("PC·2222", "3333".repeat(16))).toBe("PC·2222·3333");
  });

  test("no neighbor gets this desktop's own name", () => {
    const names = new ComputerNames();
    expect(names.label("MYPC", "aaaa", "mypc")).toBe("MYPC·aaaa");
    expect(names.label("My-Mac", "aaaa", "My.Mac")).toBe("My-Mac·aaaa");
  });

  test("one computer cannot take names without end", () => {
    const names = new ComputerNames();
    for (let i = 0; i < 100; i++) names.label(`NAME-${String(i)}`, "aaaa");
    expect(names.label("NAME-50", "bbbb")).toBe("NAME-50");
  });
});

describe("buildNameIndex", () => {
  test("of two with one name, the first in the list has it", () => {
    const index = buildNameIndex([
      { hostname: "Twin", pubkey: "bbbb" },
      { hostname: "twin", pubkey: "aaaa" },
    ]);
    expect([...index].map(([name, { pubkey }]) => [name, pubkey])).toEqual([
      ["Twin", "bbbb"],
      ["twin·aaaa", "aaaa"],
    ]);
  });

  test("this desktop keeps its own name", () => {
    const self = { hostname: "Twin", pubkey: "cccc" };
    const index = buildNameIndex(listingPeers([{ hostname: "Twin", pubkey: "aaaa" }], self));
    expect(index.get("Twin")?.pubkey).toBe("cccc");
    expect(index.get("Twin·aaaa")?.pubkey).toBe("aaaa");
  });
});
