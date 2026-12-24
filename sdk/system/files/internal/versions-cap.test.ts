import { expect, test } from "bun:test";
import { lettingGoOrder } from "./versions-cap.ts";

test("the oldest go first across all files, the last of a file once nothing else can, a named one never", () => {
  expect(
    lettingGoOrder([
      { vid: 1, recordId: "only", ts: 10 },
      { vid: 2, recordId: "many", ts: 20 },
      { vid: 3, recordId: "named", ts: 5, label: "Sent" },
      { vid: 4, recordId: "named", ts: 40 },
      { vid: 5, recordId: "many", ts: 30 },
      { vid: 6, recordId: "many", ts: 50 },
    ]),
  ).toEqual([2, 5, 4, 1, 6]);
  expect(lettingGoOrder([])).toEqual([]);
});

test("one that is over the limit by itself goes first, and pushes no other out", () => {
  const rows = [
    { vid: 1, recordId: "letter", ts: 10, held: 0 },
    { vid: 2, recordId: "disk", ts: 20, held: 90 },
    { vid: 3, recordId: "disk", ts: 30, held: 101 },
    { vid: 4, recordId: "disc", ts: 40, held: 500, label: "Mine" },
  ];
  expect(lettingGoOrder(rows, 100)).toEqual([3, 2, 1]);
});

test("clones go before other files' versions while they hold more than their part", () => {
  const rows = [
    { vid: 1, recordId: "letter", ts: 10 },
    { vid: 2, recordId: "film", ts: 20, held: 20 },
    { vid: 3, recordId: "film", ts: 30, held: 20 },
    { vid: 4, recordId: "disk", ts: 40, held: 20 },
    { vid: 5, recordId: "letter", ts: 50 },
  ];
  // Without 2 and 3 they hold 20 of 100.
  expect(lettingGoOrder(rows, 100)).toEqual([2, 3, 1, 4, 5]);
  expect(lettingGoOrder(rows, 1000)).toEqual([1, 2, 3, 4, 5]);
});

test("a version that is what the file holds now does not take the place of the one before", () => {
  const rows = [
    { vid: 1, recordId: "disk", ts: 10 },
    { vid: 2, recordId: "disk", ts: 20 },
    { vid: 3, recordId: "disk", ts: 30, live: true },
    { vid: 4, recordId: "letter", ts: 40 },
    { vid: 5, recordId: "letter", ts: 50 },
  ];
  expect(lettingGoOrder(rows)).toEqual([1, 4, 2, 3, 5]);
});
