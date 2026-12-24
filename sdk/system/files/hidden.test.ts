import { expect, test } from "bun:test";
import { shownEntries } from "./hidden.ts";

test("a name that starts with a dot is left out unless all are shown", () => {
  const entries = [{ name: "a" }, { name: ".config" }, { name: "b.txt" }, {}];
  expect(shownEntries(entries, false)).toEqual([{ name: "a" }, { name: "b.txt" }, {}]);
  expect(shownEntries(entries, true)).toHaveLength(4);
});
