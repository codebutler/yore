import { fixturePromise } from "../../../std/testing/promise.ts";
import { expect, spyOn, test } from "bun:test";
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
  // (The question, then the save there is none of here, each a turn.)
  for (let turn = 0; turn < 4; turn++) await Promise.resolve();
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
      save: () => Promise.reject(undefined),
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

test("the last save must succeed before the app hears that its window closes", async () => {
  const events: string[] = [];
  const close = (edited: boolean) =>
    authorizeDocumentClose({
      draft: true,
      edited,
      confirmDelete: () => Promise.resolve(true),
      save: () => {
        events.push("save");
        return Promise.reject(new Error("no space"));
      },
      beforeClose: ({ discards }) => {
        events.push(discards ? "given up" : "saved");
      },
    });
  // Nobody was asked, so nobody gave the edits up.
  const failure = await close(false).catch((error: unknown) => error);
  expect(failure).toMatchObject({ message: "no space" });
  expect(events).toEqual(["save"]);
  // The user chose to delete the draft.
  expect(await close(true)).toBe(true);
  expect(events).toEqual(["save", "save", "given up"]);
});

test("a teardown that fails does not hold a window whose document is saved", async () => {
  const logged = spyOn(console, "error").mockImplementation(() => {});
  try {
    const failure = new Error("the session did not end");
    const accepted = await authorizeDocumentClose({
      draft: false,
      edited: true,
      confirmDelete: () => Promise.resolve(false),
      save: () => Promise.resolve(),
      beforeClose: () => Promise.reject(failure),
    });
    expect(accepted).toBe(true);
    expect(logged.mock.calls.flat()).toContain(failure);
  } finally {
    logged.mockRestore();
  }
});
