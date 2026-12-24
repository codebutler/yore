import { fixturePromise } from "../../sdk/std/testing/promise.ts";
import { expect, spyOn, test } from "bun:test";
import * as dialogs from "../../sdk/system/dialog.ts";
import * as notices from "../../sdk/system/notify.ts";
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
    list: () => fixturePromise(() => []),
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
    await dropOnFolder(["/Home/Documents/a.txt"], "/Home/Desktop", { copy: true, files: vfs }),
  ).toEqual(["/Home/Desktop/a.txt"]);
  // Same backend, and the source is still there.
  expect(files.has("/Home/Documents/a.txt")).toBe(true);
  expect(files.has("/Home/Desktop/a.txt")).toBe(true);
  expect(calls).toEqual(["copy /Home/Documents/a.txt → /Home/Desktop/a.txt"]);
});

test("same backend moves, cross backend copies", async () => {
  const { vfs, files, calls } = fakeFiles(["/Home/Documents/a.txt", "/Home/Documents/b.txt"]);
  expect(await dropOnFolder(["/Home/Documents/a.txt"], "/Home/Desktop", { files: vfs })).toEqual([
    "/Home/Desktop/a.txt",
  ]);
  expect(files.has("/Home/Documents/a.txt")).toBe(false);
  expect(files.has("/Home/Desktop/a.txt")).toBe(true);
  expect(
    await dropOnFolder(["/Home/Documents/b.txt"], "/Neighbors/peer/Shared", { files: vfs }),
  ).toEqual(["/Neighbors/peer/Shared/b.txt"]);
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
    await dropOnFolder(["/Home/Documents/a.txt"], "/Home/Documents", { copy: true, files: vfs }),
  ).toEqual([null]);
  expect(calls).toEqual([]);
});

test("a selection that is stopped keeps what was moved, and leaves the rest", async () => {
  const from = ["a", "b", "c"].map((name) => `/Home/Documents/${name}`);
  const { vfs, files, calls } = fakeFiles(from);
  const progress = spyOn(dialogs, "progressDialog").mockImplementation((_says, onCancel) => {
    // Cancel is pressed as soon as the window is there.
    onCancel?.();
    return { close() {}, setMessage() {}, setProgress() {} } as unknown as dialogs.ProgressDialog;
  });
  const said = spyOn(notices, "notify");
  const landed: [string, number][] = [];
  try {
    const at = await dropOnFolder(from, "/Home/Desktop", {
      copy: true,
      landed: (path, index) => fixturePromise(() => void landed.push([path, index])),
      files: {
        ...vfs,
        // The second takes its time, and hears that it is to stop.
        copy: async (source, target, watch) => {
          if (source.endsWith("b"))
            await new Promise((_, reject) =>
              watch.signal?.addEventListener("abort", () => {
                reject(watch.signal?.reason as Error);
              }),
            );
          return vfs.copy(source, target, watch);
        },
      },
    });
    expect(at).toEqual(["/Home/Desktop/a", null, null]);
    expect(landed).toEqual([["/Home/Desktop/a", 0]]);
    expect(calls).toEqual(["copy /Home/Documents/a → /Home/Desktop/a"]);
    expect(from.every((path) => files.has(path))).toBe(true);
    // One window for all of them, and nothing is said of what the user did.
    expect(progress).toHaveBeenCalledTimes(1);
    expect(said).not.toHaveBeenCalled();
  } finally {
    progress.mockRestore();
    said.mockRestore();
  }
});
