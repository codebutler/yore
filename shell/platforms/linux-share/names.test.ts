import { expect, test } from "bun:test";
import { ownName, toldName } from "./names.ts";

test("a name Windows cannot have comes back as it was", () => {
  for (const name of [
    "a:b",
    'what? "yes" <no> | *',
    "back\\slash",
    "ends.",
    "ends ",
    "tab\tx",
    "Übung",
  ])
    expect(ownName(toldName(name))).toBe(name);
  expect(toldName("plain name.txt")).toBe("plain name.txt");
  expect(toldName("12:30. ")).not.toMatch(/[:]| $/);
});
