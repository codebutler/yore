import { fixturePromise } from "../../sdk/std/testing/promise.ts";
import { expect, test } from "bun:test";
import { dropOnFolder, type DropFiles } from "./drop-action.ts";

// Two backends: /Home (the user's) and /Neighbors/peer (another machine's,
// writable). A move between them fails with EXDEV, as the real VFS does.
function fakeFiles(paths: string[]) {
  const files = new Set(paths);
  const backend = (path: string) => (path.startsWith("/Neighbors/") ? "peer" : "home");
  const calls: string[] = [];
  const vfs: DropFiles = {
    isWritablePath: () => true,
    stat: (path) => fixturePromise(() => (files.has(path) ? { path } : null)),
    uniqueName: (folder, name) => {
      return fixturePromise(() => {
        let candidate = name;
        for (let n = 2; files.has(`${folder}/${candidate}`); n++)
          candidate = `${name} (${String(n)})`;
        return candidate;
      });
    },
    move: (from, to) => {
      return fixturePromise(() => {
        calls.push(`move ${from} → ${to}`);
        if (backend(from) !== backend(to))
          throw Object.assign(new Error("cross-device"), { code: "EXDEV" });
        files.delete(from);
        files.add(to);
      });
    },
    copy: (from, to) => {
      return fixturePromise(() => {
        calls.push(`copy ${from} → ${to}`);
        files.add(to);
      });
    },
  };
  return { vfs, files, calls };
}

test("Alt forces copy in dropOnFolder", async () => {
  const { vfs, files, calls } = fakeFiles(["/Home/Documents/a.txt", "/Home/Desktop"]);
  expect(
    await dropOnFolder("/Home/Documents/a.txt", "/Home/Desktop", { copy: true, files: vfs }),
  ).toBe("/Home/Desktop/a.txt");
  // Same backend, and the source is still there.
  expect(files.has("/Home/Documents/a.txt")).toBe(true);
  expect(files.has("/Home/Desktop/a.txt")).toBe(true);
  expect(calls).toEqual(["copy /Home/Documents/a.txt → /Home/Desktop/a.txt"]);
});

test("same backend moves, cross backend copies", async () => {
  const { vfs, files, calls } = fakeFiles(["/Home/Documents/a.txt", "/Home/Documents/b.txt"]);
  expect(await dropOnFolder("/Home/Documents/a.txt", "/Home/Desktop", { files: vfs })).toBe(
    "/Home/Desktop/a.txt",
  );
  expect(files.has("/Home/Documents/a.txt")).toBe(false);
  expect(files.has("/Home/Desktop/a.txt")).toBe(true);
  expect(
    await dropOnFolder("/Home/Documents/b.txt", "/Neighbors/peer/Shared", { files: vfs }),
  ).toBe("/Neighbors/peer/Shared/b.txt");
  expect(files.has("/Home/Documents/b.txt")).toBe(true);
  expect(files.has("/Neighbors/peer/Shared/b.txt")).toBe(true);
  expect(calls).toEqual([
    "move /Home/Documents/a.txt → /Home/Desktop/a.txt",
    "move /Home/Documents/b.txt → /Neighbors/peer/Shared/b.txt",
    "copy /Home/Documents/b.txt → /Neighbors/peer/Shared/b.txt",
  ]);
});

test("a copy forced onto the file's own folder still does nothing", async () => {
  const { vfs, calls } = fakeFiles(["/Home/Documents/a.txt"]);
  expect(
    await dropOnFolder("/Home/Documents/a.txt", "/Home/Documents", { copy: true, files: vfs }),
  ).toBeNull();
  expect(calls).toEqual([]);
});
