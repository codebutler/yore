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
