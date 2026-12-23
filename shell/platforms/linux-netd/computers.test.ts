import { expect, test } from "bun:test";
import { computersOf, type Rosters } from "./computers.ts";

const ada = { pubkey: "a".repeat(64), name: "Ada" };
const own = { pubkey: "b".repeat(64), name: "This One" };
const rosters = (more: Partial<Rosters>): Rosters => ({
  own: own.pubkey,
  folders: new Map(),
  sites: [],
  screens: [],
  shells: [],
  unusable: [],
  known: [],
  ...more,
});

test("what one computer offers is one entry, and this computer is none", () => {
  expect(
    computersOf(
      "/run/neighbors",
      rosters({
        folders: new Map([
          ["Ada (aaaaaaaa)", ada],
          ["This One", own],
        ]),
        sites: [ada, own],
        shells: [ada],
      }),
    ),
  ).toEqual([
    {
      id: ada.pubkey,
      name: "Ada",
      known: false,
      poses: null,
      folder: "/run/neighbors/Ada (aaaaaaaa)",
      web: true,
      screen: false,
      shell: true,
      why: null,
    },
  ]);
});

test("a computer that did not prove its key is there and offers nothing", () => {
  const found = computersOf(
    "/run/neighbors",
    rosters({ sites: [{ ...ada, name: "" }], unusable: [{ ...ada, why: "Unverified" }] }),
  );
  expect(found).toMatchObject([{ folder: null, web: false, why: "Unverified" }]);
});

test("one that proved it to one service is not called unverified by another", () => {
  const found = computersOf(
    "/run/neighbors",
    rosters({ screens: [ada], unusable: [{ ...ada, why: "Unverified" }] }),
  );
  expect(found).toMatchObject([{ screen: true, why: null }]);
});

test("one with the name of a computer the user knows, and another key, is told from it", () => {
  const other = { pubkey: "c".repeat(64), name: "ada" };
  const found = computersOf(
    "/run/neighbors",
    // The trust was given when it was shown with the start of its key.
    rosters({ shells: [ada, other], known: [{ ...ada, name: "Ada·aaaa" }] }),
  );
  expect(found.map(({ id, known, poses }) => [id[0], known, poses])).toEqual([
    ["c", false, "Ada·aaaa"],
    ["a", true, null],
  ]);
});
