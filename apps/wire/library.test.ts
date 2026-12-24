import { expect, spyOn, test } from "bun:test";
import * as files from "../../sdk/system/files.ts";
import type { FileEntry } from "../../sdk/system/files.ts";
import { required } from "../../sdk/std/testing/required.ts";
import * as settings from "./settings.ts";
import * as library from "./library.ts";

const root = "/Home/Shared";
const entry = (name: string): FileEntry => ({
  name,
  path: `${root}/${name}`,
  type: "file",
  size: 3,
});
async function fixture(rows: FileEntry[]) {
  await library.reset();
  const roots = spyOn(settings, "getShareRoots").mockReturnValue([root]);
  const list = spyOn(files, "list").mockResolvedValue(rows);
  const read = spyOn(files, "read").mockResolvedValue({ body: "abc" });
  return {
    list,
    read,
    async dispose() {
      await library.reset();
      roots.mockRestore();
      list.mockRestore();
      read.mockRestore();
    },
  };
}

test("Wire scan still fulfills before queued indexing; reset cancels queued jobs", async () => {
  const f = await fixture([entry("first.txt")]);
  try {
    await library.scan();
    expect(library.size()).toBe(1);
    expect(f.read).not.toHaveBeenCalled();
    await library.reset();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(f.read).not.toHaveBeenCalled();
    expect(library.size()).toBe(0);
  } finally {
    await f.dispose();
  }
});

test("Wire reset joins an in-flight walk and rejects its late publication", async () => {
  const f = await fixture([]);
  const pending = Promise.withResolvers<FileEntry[]>();
  f.list.mockReturnValue(pending.promise);
  let notifications = 0;
  const unsubscribe = library.subscribe(() => {
    notifications++;
  });
  try {
    const scan = library.scan();
    let settled = false;
    const reset = library.reset().then(() => {
      settled = true;
    });
    const resetNotifications = notifications;
    await Promise.resolve();
    expect(settled).toBe(false);
    pending.resolve([entry("late.txt")]);
    await reset;
    await scan;
    expect(library.size()).toBe(0);
    expect(notifications).toBe(resetNotifications);
    expect(f.read).not.toHaveBeenCalled();
  } finally {
    pending.resolve([]);
    unsubscribe();
    await f.dispose();
  }
});

test("Wire indexes two eager jobs in parallel and reset joins both without launching the third", async () => {
  const f = await fixture([entry("first.txt"), entry("second.txt"), entry("third.txt")]);
  const first = Promise.withResolvers<FileEntry>();
  const second = Promise.withResolvers<FileEntry>();
  const started = Promise.withResolvers<undefined>();
  f.read.mockImplementation(() => {
    if (f.read.mock.calls.length === 1) return first.promise;
    started.resolve(undefined);
    return second.promise;
  });
  try {
    await library.scan();
    await started.promise;
    expect(f.read).toHaveBeenCalledTimes(2);
    let settled = false;
    const reset = library.reset().then(() => {
      settled = true;
    });
    first.resolve({ body: "abc" });
    await Promise.resolve();
    await Promise.resolve();
    expect(settled).toBe(false);
    second.resolve({ body: "def" });
    await reset;
    expect(f.read).toHaveBeenCalledTimes(2);
    expect(library.size()).toBe(0);
  } finally {
    first.resolve({});
    second.resolve({});
    await f.dispose();
  }
});

test("Wire keeps unchanged catalog metadata identity and admits only actual listing names and paths", async () => {
  const malformed = entry("invalid.txt");
  Reflect.set(malformed, "path", { invalid: true });
  const f = await fixture([entry("good.txt"), entry(""), entry(".hidden"), malformed]);
  try {
    await library.scan();
    expect(library.size()).toBe(1);
    const row = required(library.getCatalog()[0], "Wire admitted catalog row");
    const metadata = { title: "Existing title" };
    row.hash = "existing-hash";
    row.meta = metadata;
    row.indexState = "done";
    row.mime = "text/plain";
    await library.scan();
    const next = required(library.getCatalog()[0], "Wire merged catalog row");
    expect(next.meta).toBe(metadata);
    expect(next.hash).toBe("existing-hash");
    expect(next.mime).toBe("text/plain");
    expect(next.indexState).toBe("done");
    expect(await library.listTree(root)).toEqual([
      { name: "good.txt", kind: "file", size: 3, ext: "txt", hash: "existing-hash" },
    ]);
    const untouchedPath: unknown = Reflect.get(malformed, "path");
    expect(untouchedPath).toEqual({ invalid: true });
  } finally {
    await f.dispose();
  }
});

test("Wire neither lists nor indexes what a symbolic link leads to", async () => {
  const link = { ...entry("key"), linkTarget: "/elsewhere" };
  const f = await fixture([link, { ...link, ...entry("up"), type: "folder" }, entry("own.txt")]);
  const stat = spyOn(files, "stat").mockImplementation((path) =>
    Promise.resolve(path.startsWith(`${root}/key`) ? link : entry("own.txt")),
  );
  try {
    await library.scan();
    expect(library.getCatalog().map((row) => row.name)).toEqual(["own.txt"]);
    expect((await library.listTree(root)).map((each) => each.name)).toEqual(["own.txt"]);
    expect(library.listTree(`${root}/key/inner`)).rejects.toThrow("not shared");
    expect(await library.isThroughLink(`${root}/own.txt`)).toBe(false);
  } finally {
    stat.mockRestore();
    await f.dispose();
  }
});

test("Wire retains handled indexing failure policy while reset observes its completion", async () => {
  const f = await fixture([entry("unreadable.txt")]);
  const failure = new Error("read refused");
  const warning = spyOn(console, "warn").mockImplementation(() => {});
  const finished = Promise.withResolvers<undefined>();
  const unsubscribe = library.subscribe(() => {
    if (library.getCatalog().some((row) => row.indexState === "failed"))
      finished.resolve(undefined);
  });
  f.read.mockRejectedValue(failure);
  try {
    await library.scan();
    await finished.promise;
    await library.reset();
    expect(warning).toHaveBeenCalledWith(
      "[wire/library] index failed for",
      `${root}/unreadable.txt`,
      failure,
    );
  } finally {
    unsubscribe();
    warning.mockRestore();
    await f.dispose();
  }
});

test("Wire offers the files of a folder that cannot be read, and none of one that is gone", async () => {
  const folder = { ...entry("Music"), type: "folder" };
  const song = { ...entry("song.txt"), path: `${root}/Music/song.txt` };
  const f = await fixture([]);
  const warning = spyOn(console, "warn").mockImplementation(() => {});
  let failure: Error | null = null;
  f.list.mockImplementation((path) => {
    if (path === root) return Promise.resolve([folder, entry("own.txt")]);
    return failure ? Promise.reject(failure) : Promise.resolve([song]);
  });
  const offered = async () => {
    await library.scan();
    return library.getCatalog().map((row) => row.name);
  };
  try {
    expect(await offered()).toEqual(["song.txt", "own.txt"]);
    failure = Object.assign(new Error("EIO"), { code: "EIO" });
    expect(await offered()).toEqual(["song.txt", "own.txt"]);
    failure = Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    expect(await offered()).toEqual(["own.txt"]);
    // The shared folder itself.
    f.list.mockRejectedValue(failure);
    expect(await offered()).toEqual([]);
  } finally {
    warning.mockRestore();
    await f.dispose();
  }
});
