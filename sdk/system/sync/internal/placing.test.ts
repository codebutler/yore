// Two shares never get one folder, however close together they are joined.

import { expect, test } from "bun:test";
import { FOLDER_TAKEN, placeShare } from "./placing.ts";

interface Share {
  readonly roomId: string;
  readonly localRoot: string;
}

function store() {
  const kept: Share[] = [];
  return {
    kept,
    list: async () => {
      await Promise.resolve();
      return [...kept];
    },
    save: async (share: Share) => {
      await Promise.resolve();
      kept.push(share);
    },
  };
}

test("of two joins into one folder at once, the second is refused", async () => {
  const shares = store();
  const first = { roomId: "a", localRoot: "/Home/Sync/Photos" };
  const second = { roomId: "b", localRoot: "/Home/Sync/Photos" };
  const [one, two] = await Promise.allSettled([
    placeShare(first, shares),
    placeShare(second, shares),
  ]);
  expect(one).toEqual({ status: "fulfilled", value: first });
  expect(two).toMatchObject({ status: "rejected", reason: { code: FOLDER_TAKEN } });
  // A refusal does not hold up the next one.
  const third = { ...second, localRoot: "/Home/Sync/Photos 2" };
  expect(await placeShare(third, shares)).toBe(third);
  expect(shares.kept).toEqual([first, third]);
});

test("a room this desktop is in already answers the share it has", async () => {
  const shares = store();
  const first = { roomId: "a", localRoot: "/Home/Sync/Photos" };
  await placeShare(first, shares);
  expect(await placeShare({ ...first, localRoot: "/Home/Sync/Photos 2" }, shares)).toBe(first);
  expect(shares.kept).toEqual([first]);
});
