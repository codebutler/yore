import { fixturePromise } from "../../std/testing/promise.ts";
import { vfsWatch } from "./internal/file-watch.ts";
import { expect, test } from "bun:test";

import { followById } from "./follow.ts";

type FollowVfs = Parameters<typeof followById>[0];
type FollowListener = Parameters<FollowVfs["watch"]>[1];

/** Every follower asks where its file is as it starts. The rest is `answer`'s. */
function afterStart(answer: () => Promise<unknown>, followers = 1) {
  let starts = 0;
  return () =>
    starts++ < followers ? Promise.resolve({ id: "record", path: "/Home/record" }) : answer();
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test("unsubscribe suppresses an admitted delayed stat completion", async () => {
  let listener: FollowListener | null = null;
  const pending = deferred<unknown>();
  let statStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    statStarted = resolve;
  });
  const changes: unknown[] = [];
  const vfs = {
    watch(_prefix: string, next: FollowListener) {
      listener = next;
      return vfsWatch(() => {
        listener = null;
      });
    },
    statById: afterStart(() => {
      statStarted();
      return pending.promise;
    }),
  } as unknown as FollowVfs;

  const unsubscribe = followById(vfs, "record", {
    onChange: (entry) => changes.push(entry),
  });
  const delivery = Promise.resolve(listener?.({ id: "record", kind: "write" }));
  await started;
  unsubscribe();
  pending.resolve({ id: "record", body: "late" });
  await delivery;
  expect(changes).toEqual([]);
});

test("move callback unsubscribe prevents the follow-up stat from starting", async () => {
  let listener: FollowListener | null = null;
  let statCalls = 0;
  let unsubscribe = () => {};
  const vfs = {
    watch(_prefix: string, next: FollowListener) {
      listener = next;
      return vfsWatch(() => {
        listener = null;
      });
    },
    statById: afterStart(() =>
      fixturePromise(() => {
        statCalls++;
        return null;
      }),
    ),
  } as unknown as FollowVfs;

  unsubscribe = followById(vfs, "record", {
    onPath: () => {
      unsubscribe();
    },
    onChange: () => {
      throw new Error("inactive move must not deliver onChange");
    },
  });
  await Promise.resolve(listener?.({ id: "record", kind: "move", to: "/Home/moved" }));
  expect(statCalls).toBe(0);
});

test("an old completion cannot affect a replacement subscription", async () => {
  const listeners = new Set<FollowListener>();
  const stats = [deferred<unknown>(), deferred<unknown>()];
  let statIndex = 0;
  const oldChanges: unknown[] = [];
  const newChanges: unknown[] = [];
  const vfs = {
    watch(_prefix: string, listener: FollowListener) {
      listeners.add(listener);
      return vfsWatch(() => {
        listeners.delete(listener);
      });
    },
    statById: afterStart(() => stats[statIndex++].promise, 2),
  } as unknown as FollowVfs;

  const unsubscribeOld = followById(vfs, "record", {
    onChange: (entry) => oldChanges.push(entry),
  });
  const oldListener = [...listeners][0];
  const oldDelivery = Promise.resolve(oldListener({ id: "record", kind: "write" }));
  unsubscribeOld();
  followById(vfs, "record", {
    onChange: (entry) => newChanges.push(entry),
  });
  stats[0].resolve({ id: "record", body: "old" });
  await oldDelivery;
  expect(oldChanges).toEqual([]);
  expect(newChanges).toEqual([]);

  const replacementListener = [...listeners][0];
  const replacementDelivery = Promise.resolve(replacementListener({ id: "record", kind: "write" }));
  stats[1].resolve({ id: "record", body: "new" });
  await replacementDelivery;
  expect(oldChanges).toEqual([]);
  expect(newChanges).toEqual([{ id: "record", body: "new" }]);
});

test("a newer delivery receipt suppresses an older delayed stat result", async () => {
  let listener: FollowListener | null = null;
  const stats = [deferred<unknown>(), deferred<unknown>()];
  let statIndex = 0;
  const changes: unknown[] = [];
  const vfs = {
    watch(_prefix: string, next: FollowListener) {
      listener = next;
      return vfsWatch(() => {
        listener = null;
      });
    },
    statById: afterStart(() => stats[statIndex++].promise),
  } as unknown as FollowVfs;

  followById(vfs, "record", { onChange: (entry) => changes.push(entry) });
  const first = Promise.resolve(listener?.({ id: "record", kind: "write" }));
  const second = Promise.resolve(listener?.({ id: "record", kind: "write" }));
  stats[0].resolve({ id: "record", body: "stale" });
  stats[1].resolve({ id: "record", body: "current" });
  await Promise.all([first, second]);
  expect(changes).toEqual([{ id: "record", body: "current" }]);
});

test("a file is gone with its folder only when nothing has its id any more", async () => {
  let listener: FollowListener | null = null;
  let answer: () => Promise<unknown> = () => Promise.reject(new Error("offline"));
  const heard: string[] = [];
  const vfs = {
    watch(_prefix: string, next: FollowListener) {
      listener = next;
      return vfsWatch(() => {
        listener = null;
      });
    },
    statById: afterStart(() => answer()),
  } as unknown as FollowVfs;
  followById(vfs, "record", {
    onPath: (path) => heard.push(String(path)),
    onGone: () => heard.push("gone"),
  });
  const tell = async (event: Parameters<FollowListener>[0]) => {
    await listener?.(event);
  };
  // A look that fails says nothing.
  await tell({ id: "folder", kind: "remove", path: "/Home" });
  expect(heard).toEqual([]);
  // It left the folder just before.
  answer = () => Promise.resolve({ id: "record", path: "/Desk/record" });
  await tell({ id: "folder", kind: "remove", path: "/Home" });
  // So what becomes of the old place is nothing to it, even where its id is
  // unknown for a moment.
  answer = () => Promise.resolve(null);
  await tell({ id: "folder", kind: "remove", path: "/Home" });
  await tell({ id: "folder", kind: "move", path: "/Home", from: "/Home", to: "/House" });
  await tell({ id: "other", kind: "remove", path: "/Desk/rec" });
  expect(heard).toEqual([]);
  // A move is told at both of its ends.
  const move = { id: "folder", kind: "move", from: "/Desk", to: "/Table" };
  await tell({ ...move, path: "/Desk" });
  await tell({ ...move, path: "/Table" });
  expect(heard).toEqual(["/Table/record"]);
  await tell({ id: "folder", kind: "remove", path: "/Table" });
  await tell({ id: "folder", kind: "remove", path: "/Table" });
  expect(heard).toEqual(["/Table/record", "gone"]);
});
