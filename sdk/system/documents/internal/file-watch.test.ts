// How often a document window hears of a file that other programs change.
import { afterEach, beforeEach, expect, jest, test } from "bun:test";

import type { KeyStrokeSample } from "../../../gui/toolkit.ts";
import type { FileBase, statById, watch } from "../../files.ts";
import type { VfsEvent } from "../../files/internal/vfs-instance.ts";
import { composingIn } from "./busy-window.ts";
import { reloading, watchFile } from "./file-watch.ts";

beforeEach(() => void jest.useFakeTimers());
afterEach(() => void jest.useRealTimers());

function watched(
  changed: (look: () => Promise<FileBase | null>) => Promise<void>,
  isBusy?: () => boolean,
) {
  const listeners = new Set<(event: VfsEvent) => unknown>();
  let close = () => {};
  const files = {
    statById: () => Promise.resolve({ modifiedAt: 2, size: 3 }),
    watch: (_prefix: string, fn: (event: VfsEvent) => unknown) => {
      listeners.add(fn);
      return { cancel: () => void listeners.delete(fn) };
    },
  };
  const look = watchFile(
    {
      own: (release: () => void) => {
        close = release;
      },
    } as never,
    "a",
    changed,
    files as unknown as { statById: typeof statById; watch: typeof watch },
    isBusy,
  );
  return {
    tell: (event: VfsEvent) => {
      for (const fn of listeners) fn(event);
    },
    close: () => {
      close();
    },
    listening: () => listeners.size,
    look,
  };
}

/** Lets time go by, and what was waiting for it run. */
async function pass(ms: number): Promise<void> {
  jest.advanceTimersByTime(ms);
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

test("a window that only shows a file reads it again once it is another", async () => {
  let file: FileBase | null = { modifiedAt: 1, size: 5 };
  let isWhole = false;
  let times = 0;
  const changed = reloading({ modifiedAt: 1, size: 5 }, () => {
    times++;
    return isWhole ? Promise.resolve() : Promise.reject(new Error("half a file"));
  });
  const look = () => Promise.resolve(file);
  await changed(look);
  expect(times).toBe(0);
  file = null;
  await changed(look);
  file = { modifiedAt: 2, size: 1 };
  expect(await changed(look).catch(() => "not read")).toBe("not read");
  isWhole = true;
  await changed(look);
  await changed(look);
  expect(times).toBe(2);
  file = { modifiedAt: 2, size: 1, generation: 1 };
  await changed(look);
  expect(times).toBe(3);
});

test("a file that goes on changing is heard about once a second", async () => {
  let times = 0;
  const { tell } = watched(() => {
    times++;
    return Promise.resolve();
  });
  for (let i = 0; i < 30; i++) {
    tell({ id: "a" });
    await pass(100);
  }
  expect(times).toBeGreaterThanOrEqual(2);
  expect(times).toBeLessThanOrEqual(4);
  await pass(2000);
  const last = times;
  await pass(5000);
  expect(times).toBe(last);
});

test("what changed before the window listened is heard when it asks, and not once it is closed", async () => {
  const shown: string[] = [];
  const { look, close } = watched(
    reloading({ modifiedAt: 1, size: 3 }, () => {
      shown.push("again");
      return Promise.resolve();
    }),
  );
  await pass(3000);
  expect(shown).toEqual([]);
  look();
  await pass(300);
  look();
  await pass(3000);
  expect(shown).toEqual(["again"]);
  close();
  look();
  expect(jest.getTimerCount()).toBe(0);
});

test("only a change of what the file holds counts", async () => {
  let times = 0;
  const { tell } = watched(() => {
    times++;
    return Promise.resolve();
  });
  tell({ id: "b" });
  tell({ id: "a", bookkeeping: true });
  tell({ id: "a", kind: "move", to: "/Home/b.txt" });
  await pass(2000);
  expect(times).toBe(0);
  tell({ kind: "lost" });
  await pass(2000);
  expect(times).toBe(1);
});

test("a change while the window is busy with the last one is heard after it", async () => {
  const first = Promise.withResolvers<undefined>();
  const second = Promise.withResolvers<undefined>();
  let times = 0;
  const { tell, close, listening } = watched(() => (times++ ? second : first).promise);
  tell({ id: "a" });
  await pass(300);
  tell({ id: "a" });
  await pass(5000);
  expect(times).toBe(1);
  first.resolve(undefined);
  await pass(0);
  await pass(1000);
  expect(times).toBe(2);
  tell({ id: "a" });
  close();
  second.resolve(undefined);
  await pass(0);
  await pass(5000);
  expect([times, listening()]).toEqual([2, 0]);
});

test("a word that is being composed is finished before the file is shown", async () => {
  let press: (sample: KeyStrokeSample) => unknown = () => {};
  const isBusy = composingIn({
    onKeyStroke(handler: typeof press) {
      press = handler;
    },
  } as never);
  let times = 0;
  const { tell } = watched(() => {
    times++;
    return Promise.resolve();
  }, isBusy);
  const key = (composing: boolean) => press({ composing } as KeyStrokeSample);
  key(true);
  tell({ id: "a" });
  await pass(300);
  await pass(1000);
  await pass(1000);
  expect(times).toBe(0);
  key(false);
  await pass(1000);
  expect(times).toBe(1);
  // One that nobody finishes does not hold it for good.
  key(true);
  tell({ id: "a" });
  for (let i = 0; i < 32; i++) await pass(1000);
  expect(times).toBe(2);
});

test("a window whose user is in the middle of something hears of the file after it", async () => {
  let isBusy = false;
  let times = 0;
  const { tell, close } = watched(
    () => {
      times++;
      // Begun while the file was being read.
      isBusy = times === 1;
      return Promise.resolve();
    },
    () => isBusy,
  );
  tell({ id: "a" });
  await pass(300);
  await pass(1000);
  await pass(1000);
  expect(times).toBe(1);
  isBusy = false;
  await pass(1000);
  expect(times).toBe(2);
  await pass(3000);
  expect(times).toBe(2);
  close();
});
