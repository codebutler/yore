import { expect, spyOn, test } from "bun:test";
import type { RealStat } from "../../../platform/real-files.ts";
import { createDiskWatches } from "./disk-watches.ts";

type Watched = {
  readonly recursive: boolean;
  readonly change: (path: string) => void;
  readonly lost: () => void;
  readonly gone: () => void;
};

/** A disk with these folders, and what is watched on it. */
function disk(...folders: string[]) {
  const there = new Set(["/", ...folders]);
  const refused = new Set<string>();
  const live = new Map<string, Watched>();
  const heard: string[] = [];
  let wanted: Record<string, boolean> = {};
  const watches = createDiskWatches({
    ops: {
      watch(path, onChange, options) {
        const code = refused.has(path) ? "EACCES" : there.has(path) ? null : "ENOENT";
        if (code) throw Object.assign(new Error(code), { code });
        const watched: Watched = {
          recursive: options?.recursive ?? true,
          change: onChange,
          lost: options?.onLost ?? (() => {}),
          gone: options?.onGone ?? (() => {}),
        };
        expect(live.has(path)).toBe(false);
        live.set(path, watched);
        return () => {
          if (live.get(path) === watched) live.delete(path);
        };
      },
      stat: async (path) => {
        await Promise.resolve();
        return there.has(path) ? ({ path } as unknown as RealStat) : null;
      },
    },
    wanted: () => new Map(Object.entries(wanted)),
    onChange: (path, folder) => heard.push(`${path} in ${folder}`),
    onLost: (folder) => heard.push(`look at ${folder}`),
  });
  return {
    there,
    refused,
    watches,
    live: () => [...live].map(([path, { recursive }]) => `${path}${recursive ? "/**" : ""}`).sort(),
    at: (path: string) => live.get(path) as Watched,
    want: (next: Record<string, boolean>) => {
      wanted = next;
      watches.sync();
    },
    /** What was heard since the last time. */
    heard: async () => {
      for (let turn = 0; turn < 10; turn++) await Promise.resolve();
      return heard.splice(0);
    },
  };
}

test("each wanted folder is watched once, and none that a watched tree covers", () => {
  const { want, live, watches } = disk("/a", "/a/b", "/a/b/c", "/d");
  want({ "/a/b": false, "/d": false });
  expect(live()).toEqual(["/a/b", "/d"]);
  want({ "/a": true, "/a/b": false, "/d": false });
  expect(live()).toEqual(["/a/**", "/d"]);
  expect(watches.covers("/a/b/c")).toBe(true);
  expect(watches.covers("/d")).toBe(true);
  expect(watches.covers("/d/e")).toBe(false);
  want({ "/a/b": false });
  expect(live()).toEqual(["/a/b"]);
  want({});
  expect(live()).toEqual([]);
});

test("a change is told with its folder; a report of the folder itself is not one", async () => {
  const { want, at, heard } = disk("/a");
  want({ "/a": false });
  at("/a").change("/a/x");
  at("/a").change("/a");
  expect(await heard()).toEqual(["/a/x in /a"]);
  at("/a").lost();
  expect(await heard()).toEqual(["look at /a"]);
});

test("a folder that is removed is waited for, and watched when it is made again", async () => {
  const { want, live, at, there, heard } = disk("/a", "/a/b");
  want({ "/a/b": false });
  there.delete("/a/b");
  at("/a/b").gone();
  expect(live()).toEqual(["/a"]);
  expect(await heard()).toEqual(["look at /a/b"]);
  // What else comes there is nothing to it.
  at("/a").change("/a/other");
  expect(await heard()).toEqual([]);
  there.add("/a/b");
  at("/a").change("/a/b");
  expect(live()).toEqual(["/a/b"]);
  expect(await heard()).toEqual(["look at /a/b"]);
  at("/a/b").change("/a/b/x");
  expect(await heard()).toEqual(["/a/b/x in /a/b"]);
});

test("another folder in its place is watched instead", async () => {
  const { want, live, at, heard } = disk("/a");
  want({ "/a": false });
  const first = at("/a");
  first.gone();
  expect(live()).toEqual(["/a"]);
  expect(at("/a")).not.toBe(first);
  expect(await heard()).toEqual(["look at /a"]);
});

test("a folder is waited for step by step, also when several come at once", async () => {
  const { want, live, at, there, heard } = disk("/a");
  want({ "/a/b/c/d": false });
  await heard();
  expect(live()).toEqual(["/a"]);
  there.add("/a/b");
  at("/a").change("/a/b");
  expect(live()).toEqual(["/a/b"]);
  // The others come before anything could be told of them.
  for (const path of ["/a/b/c", "/a/b/c/d"]) there.add(path);
  expect(await heard()).toEqual(["look at /a/b/c/d"]);
  expect(live()).toEqual(["/a/b/c/d"]);
});

test("a folder that comes while its watch begins is not missed", async () => {
  const { want, live, there, heard } = disk("/a");
  want({ "/a/b": false });
  there.add("/a/b");
  expect(await heard()).toEqual(["look at /a/b"]);
  expect(live()).toEqual(["/a/b"]);
});

test("a waiting that is no longer wanted ends", async () => {
  const { want, live, there, heard } = disk("/a");
  want({ "/a/b": false });
  want({});
  there.add("/a/b");
  expect(await heard()).toEqual([]);
  expect(live()).toEqual([]);
});

test("a folder that may not be watched is said once, and is not tried again", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const { want, live, refused, heard } = disk("/a", "/b");
    refused.add("/a");
    want({ "/a": false, "/b": false });
    want({ "/a": false });
    expect(await heard()).toEqual([]);
    expect(live()).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
  } finally {
    warn.mockRestore();
  }
});
