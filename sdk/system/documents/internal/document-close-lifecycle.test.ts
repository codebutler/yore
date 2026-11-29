import { fixturePromise } from "../../../std/testing/promise.ts";
import { expect, test } from "bun:test";
import { authorizeDocumentClose } from "./document-close-lifecycle.ts";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}

test("accepted document close awaits persistence after confirmation", async () => {
  const save = deferred();
  const events: string[] = [];
  const authorization = authorizeDocumentClose({
    draft: true,
    edited: true,
    confirmDelete: () => {
      return fixturePromise(() => {
        events.push("confirmed");
        return true;
      });
    },
    beforeClose: async () => {
      events.push("save-started");
      await save.promise;
      events.push("save-finished");
    },
  });
  await Promise.resolve();
  expect(events).toEqual(["confirmed", "save-started"]);
  save.resolve();
  expect(await authorization).toBe(true);
  expect(events).toEqual(["confirmed", "save-started", "save-finished"]);
});

test("cancel skips persistence and exact falsey save failures reject authorization", async () => {
  let saves = 0;
  expect(
    await authorizeDocumentClose({
      draft: true,
      edited: true,
      confirmDelete: () => fixturePromise(() => false),
      beforeClose: () => {
        saves++;
      },
    }),
  ).toBe(false);
  expect(saves).toBe(0);

  let failure: unknown = Symbol("no failure");
  try {
    await authorizeDocumentClose({
      draft: false,
      edited: false,
      confirmDelete: () => {
        return fixturePromise(() => {
          throw new Error("saved documents do not prompt");
        });
      },
      // Retain the original failure value in this propagation/cleanup regression.
      // oxlint-disable-next-line typescript/prefer-promise-reject-errors
      beforeClose: () => Promise.reject(undefined),
    });
  } catch (error) {
    failure = error;
  }
  expect(failure).toBeUndefined();
});

test("retirement during confirmation prevents persistence", async () => {
  const confirmation = deferred();
  let active = true;
  let saves = 0;
  const authorization = authorizeDocumentClose({
    draft: true,
    edited: true,
    confirmDelete: async () => {
      await confirmation.promise;
      return true;
    },
    beforeClose: () => {
      saves++;
    },
    current: () => active,
  });
  active = false;
  confirmation.resolve();
  expect(await authorization).toBe(false);
  expect(saves).toBe(0);
});
