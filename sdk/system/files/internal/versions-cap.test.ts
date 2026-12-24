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
  expect(lettingGoOrder(rows, 100)).toEqual([3, 1, 2]);
});
