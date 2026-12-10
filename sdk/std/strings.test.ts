import { describe, expect, test } from "bun:test";
import { downcase, globMatch, upcase } from "./strings.ts";
import { createTestVM } from "../wren/test-vm.ts";

describe("Strings TypeScript helpers", () => {
  test("upcase and downcase handle ASCII and Unicode", () => {
    expect(upcase("")).toBe("");
    expect(upcase("hello, world!")).toBe("HELLO, WORLD!");
    expect(upcase("café naïve")).toBe("CAFÉ NAÏVE");
    expect(upcase("straße")).toBe("STRASSE");
    expect(downcase("")).toBe("");
    expect(downcase("HELLO, WORLD!")).toBe("hello, world!");
    expect(downcase("CAFÉ NAÏVE")).toBe("café naïve");
    expect(downcase("ΩMEGA")).toBe("ωmega");
  });

  test("globMatch handles literals, wildcards, character classes, escapes, and Unicode", () => {
    expect(globMatch("", "")).toBe(true);
    expect(globMatch("", "*")).toBe(true);
    expect(globMatch("", "***")).toBe(true);
    expect(globMatch("", "?")).toBe(false);
    expect(globMatch("abc", "abc")).toBe(true);
    expect(globMatch("abc", "abd")).toBe(false);
    expect(globMatch("report.wren", "*.wren")).toBe(true);
    expect(globMatch("report.txt", "*.wren")).toBe(false);
    expect(globMatch("a/b/c.wren", "a/*/c.*")).toBe(true);
    expect(globMatch("line1\nline2", "line1*line2")).toBe(true);
    expect(globMatch("cat", "c?t")).toBe(true);
    expect(globMatch("coat", "c?t")).toBe(false);
    expect(globMatch("😀", "?")).toBe(true);
    expect(globMatch("item3", "item[0-9]")).toBe(true);
    expect(globMatch("itema", "item[0-9]")).toBe(false);
    expect(globMatch("itemb", "item[c-a]")).toBe(true);
    expect(globMatch("item-", "item[a-]")).toBe(true);
    expect(globMatch("item-", "item[-a]")).toBe(true);
    expect(globMatch("hello*world", "hello\\*world")).toBe(true);
    expect(globMatch("helloXworld", "hello\\*world")).toBe(false);
    expect(globMatch("a?b", "a\\?b")).toBe(true);
    expect(globMatch("aXb", "a\\?b")).toBe(false);
    expect(globMatch("a[0]", "a\\[0]")).toBe(true);
    expect(globMatch("a\\", "a\\")).toBe(true);
    expect(globMatch("a", "[")).toBe(false);
    expect(globMatch("a", "[a")).toBe(false);
    expect(globMatch("a".repeat(200) + "c", "*a*a*a*a*a*b")).toBe(false);
  });
});

describe("std/strings in Wren VM", () => {
  for (const thread of ["main", "worker"] as const) {
    test(`${thread}: Strings.upcase, downcase, and globMatch run in VM thread`, async () => {
      const vm = await createTestVM({ thread, stdlib: true });
      try {
        const rc = await vm.interpret(`
import "std/strings" for Strings
System.print(Strings.upcase("café"))
System.print(Strings.downcase("WREN"))
System.print(Strings.globMatch("hello.wren", "*.wren"))
System.print(Strings.globMatch("hello.txt", "*.wren"))
System.print(Strings.globMatch("img_07.png", "img_[0-9][0-9].png"))
System.print(Strings.globMatch("a*b", "a\\\\*b"))
`);
        expect(rc).toBe(0);
        expect(vm.errors()).toEqual([]);
        expect(vm.output()).toBe("CAFÉ\nwren\ntrue\nfalse\ntrue\ntrue\n");
      } finally {
        await vm.dispose();
      }
    });
  }
});
