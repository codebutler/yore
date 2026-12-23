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
      ["lo\u034fcal\ufe0f", "local·abcd"],
      ["\u3164", "Computer·abcd"],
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
    // The mark between them and what looks like it are nobody's to type.
    for (const announced of [
      "PC·2222",
      "PC・2222",
      "PC•2222",
      "PC\u03872222",
      "PC∙2222",
      "PC⋅2222",
    ])
      expect(new ComputerNames().label(announced, "3333".repeat(16))).toBe("PC-2222");
    // The computer whose key it is may say it.
    expect(names.label("PC·2222", "2222".repeat(16))).toBe("PC·2222");
    // Another key that starts the same gets more of its own.
    expect(names.label("PC", `22224444${"5".repeat(56)}`)).toBe("PC·22224444");
  });

  test("a finished label stays as it is", () => {
    const pieces = [
      ...Array.from("aZ09 -.:/\\'#·・•\u0387\u200b\u200d\ufe0f\u3164\u0301\u0308\u0338\u00a8"),
      ...Array.from("éßİıΣשלוםあパﾊﾟ、。한\u1112\u1161\u11abไทย👩🏽‍💻\ufdfa㍿①ﬁ"),
      "local",
      "localhost",
      "0x",
      "123",
      "abcd",
      "·abcd",
      "·abcdabcd",
      "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
      "パソコンのなまえパソコンのなまえ",
    ];
    // A fixed sequence, so a failure comes back.
    let state = 7;
    const next = (n: number) => (state = (state * 48271) % 2147483647) % n;
    for (let i = 0; i < 20_000; i++) {
      const announced = Array.from(
        { length: 1 + next(12) },
        () => pieces[next(pieces.length)],
      ).join("");
      const names = new ComputerNames();
      if (i % 2) names.label(announced, "9".repeat(64));
      const label = names.label(announced, KEY);
      expect(safeComputerName(label, KEY)).toBe(label);
      expect(names.label(label, KEY)).toBe(label);
      expect([...buildNameIndex([{ hostname: label, pubkey: KEY }]).keys()]).toEqual([label]);
    }
  });

  test("no neighbor gets this desktop's own name", () => {
    const names = new ComputerNames();
    expect(names.label("MYPC", "aaaa", { own: "mypc" })).toBe("MYPC·aaaa");
    expect(names.label("My-Mac", "aaaa", { own: "My.Mac" })).toBe("My-Mac·aaaa");
  });

  test("one connection keeps the latest few names of a key", () => {
    const names = new ComputerNames();
    for (let i = 0; i < 100; i++)
      expect(names.label(`NAME-${String(i)}`, "aaaa", { peerId: "p", now: i })).toBe(
        `NAME-${String(i)}`,
      );
    expect(names.label("NAME-50", "cccc", { now: 100 })).toBe("NAME-50");
    expect(names.label("NAME-99", "cccc", { now: 100 })).toBe("NAME-99·cccc");
  });

  test("and drops no other key's, whatever keys it gives", () => {
    const names = new ComputerNames();
    const key = (i: number) => i.toString(16).padStart(8, "0").repeat(8);
    for (let i = 0; i < 100; i++)
      expect(names.label(`NAME-${String(i)}`, key(i), { peerId: "p", now: i })).toBe(
        i < 8 ? `NAME-${String(i)}` : `NAME-${String(i)}·${key(i).slice(0, 32)}`,
      );
    for (let i = 0; i < 8; i++)
      expect(names.label(`NAME-${String(i)}`, key(200), { now: 100 })).toBe(
        `NAME-${String(i)}·${key(200).slice(0, 4)}`,
      );
    // Until those are long gone.
    expect(names.label("LATER", key(300), { peerId: "p", now: 25 * 60 * 60_000 })).toBe("LATER");
  });

  test("a full list keeps who has a name, and shows a newcomer with its key", () => {
    const names = new ComputerNames();
    const key = (i: number) => i.toString(16).padStart(8, "0").repeat(8);
    for (let i = 0; i < 2000; i++) names.label(`PC-${String(i)}`, key(i), { now: i });
    expect(names.label("NEW-PC", "c".repeat(64), { now: 2000 })).toBe(`NEW-PC·${"c".repeat(32)}`);
    for (const i of [0, 1, 1999])
      expect(names.label(`PC-${String(i)}`, key(i), { now: 2000 })).toBe(`PC-${String(i)}`);
    // Those that are long gone make room.
    const later = 2000 + 25 * 60 * 60_000;
    expect(names.label("NEW-PC", "c".repeat(64), { now: later })).toBe("NEW-PC");
  });

  test("a computer that is long gone lets go of its name", () => {
    const names = new ComputerNames();
    const hour = 60 * 60_000;
    names.label("OLD-PC", "bbbb", { now: 0 });
    expect(names.label("OLD-PC", "aaaa", { now: 23 * hour })).toBe("OLD-PC·aaaa");
    expect(names.label("OLD-PC", "aaaa", { now: 25 * hour })).toBe("OLD-PC");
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
