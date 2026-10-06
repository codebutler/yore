import { expect, test } from "bun:test";
import { createPagePersistence } from "./persistence.ts";

test("unchanged admitted markup does not rewrite source; changed snapshots save in order", async () => {
  const writes: string[] = [];
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  const owner = createPagePersistence(async (html) => {
    writes.push(html);
    if (html === "first") await wait;
  });
  owner.loaded("<p>normalized</p>");
  await owner.save("<p>normalized</p>");
  expect(writes).toEqual([]);
  const first = owner.save("first");
  const second = owner.save("second");
  await Promise.resolve();
  await Promise.resolve();
  expect(writes).toEqual(["first"]);
  let settled = false;
  void second.then(() => {
    settled = true;
  });
  expect(settled).toBe(false);
  release();
  await first;
  await second;
  expect(writes).toEqual(["first", "second"]);
  await owner.save("second");
  expect(writes).toEqual(["first", "second"]);
});

test("failed saves retain original failure identity and can be retried", async () => {
  const failure = { code: "EROFS", cause: "test write failure" };
  let calls = 0;
  const owner = createPagePersistence(async () => {
    if (++calls === 1) throw failure;
  });
  const first = owner.save("changed");
  expect(owner.settled()).toBe(first);
  expect(await first.catch((error) => error)).toBe(failure);
  expect(await owner.settled().catch((error) => error)).toBe(failure);
  await owner.save("changed");
  expect(calls).toBe(2);
  await owner.save("changed");
  expect(calls).toBe(2);
});
