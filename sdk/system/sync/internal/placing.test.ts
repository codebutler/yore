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

test.each([
  ["another case", "/Home/Sync/Photos", "/Home/Sync/photos"],
  ["the other spelling of é", "/Home/Sync/Caf\u00e9", "/Home/Sync/Cafe\u0301"],
  ["inside it", "/Home/Sync/Photos", "/Home/Sync/photos/Trips"],
  ["around it", "/Home/Sync/Photos/Trips", "/Home/Sync/Photos/"],
])("a folder that is another share's is refused: %s", async (how, has, wants) => {
  const shares = store();
  shares.kept.push({ roomId: "a", localRoot: has });
  const refused = await placeShare({ roomId: "b", localRoot: wants }, shares).catch(
    (error: unknown) => error,
  );
  expect(refused).toMatchObject({ code: FOLDER_TAKEN });
  if (how === "inside it") expect(String(refused)).toContain("Stop sharing it first");
  expect(shares.kept).toHaveLength(1);
  // One that only begins with the same letters is another folder.
  await placeShare({ roomId: "c", localRoot: `${has} 2` }, shares);
  expect(shares.kept).toHaveLength(2);
});
