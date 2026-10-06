import { expect, test } from "bun:test";
import { createBrowserDatabaseCache, closeSessionDatabases } from "./database.ts";

test("terminal retirement waits for pending opens, closes all owners and rejects reacquisition", async () => {
  let complete!: (db: IDBDatabase) => void;
  let opens = 0;
  const calls: string[] = [];
  const first = createBrowserDatabaseCache(() => {
    opens++;
    return new Promise((resolve) => {
      complete = resolve;
    });
  });
  const second = createBrowserDatabaseCache(
    async () =>
      ({
        close() {
          calls.push("second");
        },
      }) as IDBDatabase,
  );
  const pending = first();
  expect(first()).toBe(pending);
  await second();
  const done = closeSessionDatabases();
  expect(closeSessionDatabases()).toBe(done);
  await expect(first()).rejects.toThrow("session has ended");
  complete({
    close() {
      calls.push("first");
    },
  } as IDBDatabase);
  await done;
  expect(calls.sort()).toEqual(["first", "second"]);
  expect(opens).toBe(1);
  await expect(second()).rejects.toThrow("session has ended");
});
