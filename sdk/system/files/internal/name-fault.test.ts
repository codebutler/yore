import { expect, test } from "bun:test";
import { nameFault } from "./name-fault.ts";

test("a name a disk can hold has no fault", () => {
  for (const name of ["a", "Letter to Ada.txt", ".hidden", "...", "a:b", "é".repeat(127)])
    expect(nameFault(name)).toBeNull();
});

test("a path is no name, whatever it leads to", () => {
  for (const name of ["/tmp/a.txt", "~/a.txt", "sub/a.txt", "a/"])
    expect(nameFault(name)).toBe("A name can’t contain “/”.");
});

test("the names every folder has already, and none at all", () => {
  for (const name of ["", "  ", ".", ".."]) expect(nameFault(name)).toBe("Choose another name.");
});

test("a name is measured in the bytes it takes on the disk", () => {
  expect(nameFault("a".repeat(255))).toBeNull();
  expect(nameFault("a".repeat(256))).toBe("This name is too long.");
  expect(nameFault("é".repeat(128))).toBe("This name is too long.");
});
