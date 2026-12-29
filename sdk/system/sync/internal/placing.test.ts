// Two shares never get one folder. How close together they are joined is
// shares.test.ts's.

import { expect, test } from "bun:test";
import { FOLDER_TAKEN, inTurn, isFolderTaken, requireOwnRoot } from "./placing.ts";

test("shares are placed one after another, and a refusal does not hold up the next", async () => {
  const done: string[] = [];
  const slow = inTurn(async () => {
    await Bun.sleep(5);
    done.push("first");
    throw new Error("refused");
  });
  const next = inTurn(() => Promise.resolve(done.push("second")));
  expect(await slow.catch(() => "refused")).toBe("refused");
  await next;
  expect(done).toEqual(["first", "second"]);
});

test.each([
  ["another case", "/Home/Sync/Photos", "/Home/Sync/photos"],
  ["the other spelling of é", "/Home/Sync/Caf\u00e9", "/Home/Sync/Cafe\u0301"],
  ["inside it", "/Home/Sync/Photos", "/Home/Sync/photos/Trips"],
  ["around it", "/Home/Sync/Photos/Trips", "/Home/Sync/Photos/"],
])("a folder that is another share's is refused: %s", (how, has, wants) => {
  const shares = [{ localRoot: has }];
  let refused: unknown;
  try {
    requireOwnRoot(wants, shares);
  } catch (error) {
    refused = error;
  }
  expect(refused).toMatchObject({ code: FOLDER_TAKEN });
  expect(isFolderTaken(refused)).toBe(true);
  if (how === "inside it") expect(String(refused)).toContain("Stop sharing it first");
  // One that only begins with the same letters is another folder.
  expect(() => {
    requireOwnRoot(`${has} 2`, shares);
  }).not.toThrow();
});
