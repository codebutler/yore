import { expect, test } from "bun:test";
import {
  findRows,
  findStatus,
  insideNote,
  joinMatches,
  walkFind,
  type FindEntry,
} from "./store.ts";
import { bindFileSystem } from "../../sdk/system/files/internal/files-binding.ts";
import {
  createMemoryByteTree,
  createMemoryMetaStore,
} from "../../sdk/system/files/internal/backends/memory-tree-store.ts";
import {
  createTreeUserFs,
  createTreeUserFsStorage,
} from "../../sdk/system/files/internal/backends/tree-user-fs.ts";
import { applicationVfs, createVfsInstance } from "../../sdk/system/files/internal/vfs-instance.ts";

/** The files say which folder is the Trash, which has a name of its own. */
function withTrash<T>(read: () => T): T {
  const release = bindFileSystem({
    folder: () => "/Home/.Trash",
  } as unknown as Parameters<typeof bindFileSystem>[0]);
  try {
    return read();
  } finally {
    release();
  }
}

test("a match's row marks the query in its name and says which folder it is in", () => {
  const rows = withTrash(() =>
    findRows(
      [
        { path: "/Home/Documents", type: "folder", name: "Documents" },
        { path: "/Home/Documents/Work/To Do.txt", type: "note", name: "To Do.txt" },
        { path: "/Home/Pictures/odd", type: "image", label: "Shown Name" },
      ],
      "/Home",
      " DO ",
    ),
  );
  expect(rows.map((row) => [row.id, row.name, row.match, row.location])).toEqual([
    ["/Home/Documents", "Documents", [0, 2], "Home"],
    ["/Home/Documents/Work/To Do.txt", "To Do.txt", [3, 5], "Documents/Work"],
    ["/Home/Pictures/odd", "Shown Name", null, "Pictures"],
  ]);
});

test("files that are found by what is in them come after those found by name, each once", () => {
  const file = (name: string, around?: string): FindEntry => ({
    path: `/Home/${name}`,
    type: "note",
    name,
    ...(around ? { around } : {}),
  });
  expect(
    joinMatches(
      [file("tea.txt"), file("teapot.txt")],
      [file("list.txt", "…buy tea"), file("tea.txt", "tea at five")],
    ),
  ).toEqual([file("tea.txt", "tea at five"), file("teapot.txt"), file("list.txt", "…buy tea")]);
});

test("Find says how many files it did not look into yet, and why", () => {
  expect(insideNote({ left: 0, waits: "battery" })).toBe("");
  expect(insideNote({ left: 1, waits: "" })).toBe("1 file still to read");
  expect(insideNote({ left: 2100, waits: "battery" })).toBe(
    "2,100 files still to read, when plugged in",
  );
  expect(insideNote({ left: 0, waits: "stuck" })).toBe("Can’t look inside new files right now");
});

test("matches under the computer root are placed from the root", () => {
  const [top, deep] = findRows(
    [
      { path: "/Apps", type: "folder", name: "Apps" },
      { path: "/Apps/Games/DOOM", type: "app", name: "DOOM" },
    ],
    "/",
    "o",
  );
  expect(top?.location).toBe("Yore Computer");
  expect(deep?.location).toBe("Apps/Games");
});

test("the status line counts the matches and names the searched folder", () => {
  const idle = { searching: false, capped: false };
  const status = (...asked: Parameters<typeof findStatus>) => withTrash(() => findStatus(...asked));
  expect(status("/", null, { searching: true, capped: false })).toBe("Searching Yore Computer…");
  expect(status("/Home", 0, { searching: true, capped: false })).toBe("Searching Home…");
  expect(status("/Home", 0, idle)).toBe("No matches in Home");
  expect(status("/Home", 1, idle)).toBe("1 match in Home");
  expect(status("/Home", 3, { searching: true, capped: false })).toBe("3 matches in Home");
  expect(status("/Home", 500, { searching: false, capped: true })).toBe("500+ matches in Home");
  expect(status("/Home/.Trash", 1, idle)).toBe("1 match in Trash");
});

test("walkFind skips /Home/Library/linux when searching /Home, but searches inside when started there", async () => {
  const tree = createMemoryByteTree();
  const meta = createMemoryMetaStore();
  const storage = createTreeUserFsStorage({ tree, meta, name: "tree:find" });
  const vfs = createVfsInstance({ userFs: createTreeUserFs(storage) });
  await vfs.init();
  await vfs.mkdir("/Home/Library/linux/etc");
  await vfs.writeText("/Home/Library/linux/etc/hosts", "127.0.0.1 localhost");
  await vfs.writeText("/Home/Documents/hosts.txt", "my hosts");

  const release = bindFileSystem({ ...applicationVfs(vfs), invalidate: vfs.invalidate });
  try {
    let fromHome: FindEntry[] = [];
    await walkFind(
      "/Home",
      "hosts",
      (hits) => {
        fromHome = hits;
      },
      () => true,
    );
    expect(fromHome.map((h) => h.path)).toEqual(["/Home/Documents/hosts.txt"]);

    let fromLinux: FindEntry[] = [];
    await walkFind(
      "/Home/Library/linux",
      "hosts",
      (hits) => {
        fromLinux = hits;
      },
      () => true,
    );
    expect(fromLinux.map((h) => h.path)).toEqual(["/Home/Library/linux/etc/hosts"]);
  } finally {
    release();
    await vfs.dispose();
  }
});
