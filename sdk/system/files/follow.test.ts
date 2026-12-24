import { fixturePromise } from "../../std/testing/promise.ts";
import { vfsWatch } from "./internal/file-watch.ts";
import { expect, test } from "bun:test";

import { followById } from "./follow.ts";

type FollowVfs = Parameters<typeof followById>[0];
type FollowListener = Parameters<FollowVfs["watch"]>[1];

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
    async statById() {
      statStarted();
      return pending.promise;
    },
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
    statById() {
      return fixturePromise(() => {
        statCalls++;
        return null;
      });
    },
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
    statById() {
      return stats[statIndex++].promise;
    },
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
    statById() {
      return stats[statIndex++].promise;
    },
  } as unknown as FollowVfs;

  followById(vfs, "record", { onChange: (entry) => changes.push(entry) });
  const first = Promise.resolve(listener?.({ id: "record", kind: "write" }));
  const second = Promise.resolve(listener?.({ id: "record", kind: "write" }));
  stats[0].resolve({ id: "record", body: "stale" });
  stats[1].resolve({ id: "record", body: "current" });
  await Promise.all([first, second]);
  expect(changes).toEqual([{ id: "record", body: "current" }]);
});

/** A follower of the file "record", over a storage that says what `where` does. */
function follower(where: () => Promise<string | null>) {
  let listener: FollowListener | null = null;
  const heard: string[] = [];
  const vfs = {
    watch(_prefix: string, next: FollowListener) {
      listener = next;
      return vfsWatch(() => {
        listener = null;
      });
    },
    pathFor: () => where(),
  } as unknown as FollowVfs;
  followById(vfs, "record", {
    onPath: (path) => heard.push(String(path)),
    onGone: () => heard.push("gone"),
  });
  const tell = async (event: Record<string, unknown>) => {
    await listener?.({ id: "folder", ...event } as Parameters<FollowListener>[0]);
  };
  return { heard, tell };
}

test("a file is gone with its folder only when nothing has its id any more", async () => {
  let answer: () => Promise<string | null> = () => Promise.resolve("/Home/record");
  const { heard, tell } = follower(() => answer());
  const removed = (path: string) => tell({ kind: "remove", path, untold: true });
  // A look that fails says nothing.
  answer = () => Promise.reject(new Error("offline"));
  await removed("/Home");
  expect(heard).toEqual([]);
  // It left the folder just before.
  answer = () => Promise.resolve("/Desk/record");
  await removed("/Home");
  // So what becomes of the old place is nothing to it, even where its id is
  // unknown for a moment.
  answer = () => Promise.resolve(null);
  await removed("/Home");
  await tell({ kind: "move", path: "/Home", from: "/Home", to: "/House" });
  await removed("/Desk/rec");
  expect(heard).toEqual([]);
  // A move is told at both of its ends.
  const move = { kind: "move", from: "/Desk", to: "/Table" };
  await tell({ ...move, path: "/Desk" });
  await tell({ ...move, path: "/Table" });
  expect(heard).toEqual(["/Table/record"]);
  await removed("/Table");
  await removed("/Table");
  expect(heard).toEqual(["/Table/record", "gone"]);
});

test("a folder that went closes nothing where the storage tells of each file itself", async () => {
  // A disk that was pulled out: nobody finds its files, and they may be back.
  let answer: string | null = "/Volumes/Stick/record";
  const { heard, tell } = follower(() => Promise.resolve(answer));
  await tell({ kind: "write", path: "/Home" });
  answer = null;
  await tell({ kind: "remove", path: "/Volumes/Stick" });
  expect(heard).toEqual([]);
  await tell({ id: "record", kind: "remove", path: "/Volumes/Stick/record" });
  expect(heard).toEqual(["gone"]);
});

test("a folder that moves while its file is looked for is followed", async () => {
  const looked = deferred<string | null>();
  const { heard, tell } = follower(() => looked.promise);
  const told = tell({ kind: "move", path: "/Desk", from: "/Desk", to: "/Table" });
  looked.resolve("/Table/record");
  await told;
  expect(heard).toEqual(["/Table/record"]);
});

test("a file whose folder goes while it is looked for is gone, once", async () => {
  let looked = deferred<string | null>();
  const { heard, tell } = follower(() => looked.promise);
  const told = [
    tell({ kind: "remove", path: "/Desk", untold: true }),
    tell({ kind: "remove", path: "/Table", untold: true }),
  ];
  looked.resolve(null);
  await Promise.all(told);
  expect(heard).toEqual(["gone"]);

  // Not when it is found after all,
  looked = deferred();
  const moved = follower(() => looked.promise);
  const away = moved.tell({ kind: "remove", path: "/Desk", untold: true });
  looked.resolve("/Table/record");
  await away;
  expect(moved.heard).toEqual([]);
  await moved.tell({ kind: "move", from: "/Table", to: "/Shelf" });
  expect(moved.heard).toEqual(["/Shelf/record"]);

  // nor when the look fails, or a folder goes later: that says nothing of it.
  const failing = follower(() => Promise.reject(new Error("offline")));
  await failing.tell({ kind: "remove", path: "/Desk", untold: true });
  expect(failing.heard).toEqual([]);
  const unknown = follower(() => Promise.resolve(null));
  await new Promise((resolve) => setTimeout(resolve)); // it has been looked for
  await unknown.tell({ kind: "remove", path: "/Desk", untold: true });
  expect(unknown.heard).toEqual([]);
});
