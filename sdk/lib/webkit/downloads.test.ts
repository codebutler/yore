import { afterEach, expect, test } from "bun:test";
import { bindFileSystem } from "../../system/files/internal/files-binding.ts";
import { replaceByDownload } from "./downloads.ts";

let bound = () => {};
function release() {
  bound();
  bound = () => {};
}
afterEach(release);

/** A disk of these files, whose moves may fail. */
function disk(first: Record<string, string>, fails: "move" | "moveToTrash" | null = null) {
  const files = new Map(Object.entries(first));
  const go = (from: string, to: string, by: string) => {
    if (by === fails) return Promise.reject(new Error("EACCES: not allowed"));
    if (files.has(to)) return Promise.reject(new Error(`EEXIST: ${to}`));
    files.set(to, files.get(from) ?? "");
    files.delete(from);
    return Promise.resolve(to);
  };
  bound = bindFileSystem({
    stat: (path: string) => Promise.resolve(files.has(path) ? { path } : null),
    move: (from: string, to: string) => go(from, to, "move"),
    moveToTrash: (path: string) => go(path, path.replace("/home", "/trash"), "moveToTrash"),
    restoreFromTrash: (path: string) => go(path, path.replace("/trash", "/home"), "restore"),
  } as never);
  return () => Object.fromEntries(files);
}

test("a finished download takes the file's place, which goes to the Trash", async () => {
  const files = disk({ "/home/a.pdf": "old", "/home/a.pdf.part": "new" });
  expect(await replaceByDownload("/home/a.pdf.part", "/home/a.pdf")).toBe(true);
  expect(files()).toEqual({ "/home/a.pdf": "new", "/trash/a.pdf": "old" });
});

test("the file may be gone by then", async () => {
  const files = disk({ "/home/a.pdf.part": "new" });
  expect(await replaceByDownload("/home/a.pdf.part", "/home/a.pdf")).toBe(true);
  expect(files()).toEqual({ "/home/a.pdf": "new" });
});

test("nothing is lost when it cannot, and the user is told", async () => {
  for (const fails of ["moveToTrash", "move"] as const) {
    const files = disk({ "/home/a.pdf": "old", "/home/a.pdf.part": "new" }, fails);
    const told: string[] = [];
    const tell = (text: string) => told.push(text);
    expect(await replaceByDownload("/home/a.pdf.part", "/home/a.pdf", tell)).toBe(false);
    expect(files()).toEqual({ "/home/a.pdf": "old", "/home/a.pdf.part": "new" });
    expect(told).toEqual([
      "“a.pdf” was not replaced: EACCES: not allowed. The download is “a.pdf.part”",
    ]);
    release();
  }
});
