import { expect, test } from "bun:test";
import { YoreError } from "../../../std/errors.ts";
import { fileFailureReason, moveDocumentFile, moveToFreeName } from "./document-move.ts";

/** Files by path, each its own id, and folders, whose id is their path. */
function fakeFiles(paths: Record<string, string>) {
  const at = new Map(Object.entries(paths));
  const failed = (code: string) => Promise.reject(new YoreError(code, code));
  const pathOf = (id: string) =>
    id.startsWith("/") ? id : (Array.from(at).find(([, item]) => item === id)?.[0] ?? null);
  let failNext: string | null = null;
  const take = (from: string, to: string) => {
    at.set(to, at.get(from) ?? "");
    at.delete(from);
    return Promise.resolve(to);
  };
  const files = {
    pathFor: (id: string) => Promise.resolve(pathOf(id)),
    stat: (path: string) => Promise.resolve({ id: at.get(path) ?? path }),
    async renameById(
      id: string,
      { name, parentId }: { name?: string; parentId?: string | null } = {},
    ) {
      const from = pathOf(id);
      if (from === null) return failed("ENOENT");
      const cut = from.lastIndexOf("/");
      const path = `${parentId ?? from.slice(0, cut)}/${name ?? from.slice(cut + 1)}`;
      const code = at.has(path) ? "EEXIST" : failNext;
      if (code) return failed(code);
      return { path: await take(from, path) };
    },
    moveToTrash: (path: string, _was?: string, { id }: { id?: string } = {}) =>
      at.get(path) === id ? take(path, `/Trash${path}`) : failed("EBUSY"),
    restoreFromTrash: (path: string) => take(path, path.slice("/Trash".length)),
  };
  return {
    // (A file is there or it is not: the rest of an entry is not asked for.)
    files: files as unknown as Parameters<typeof moveDocumentFile>[0],
    at,
    all: () => Object.fromEntries(at),
    fail: (code: string) => {
      failNext = code;
    },
  };
}

test("a document is moved over another only when the user says so, and that one is in the Trash", async () => {
  const { files, all } = fakeFiles({ "/a/doc": "mine", "/b/doc": "other" });
  const asked: string[] = [];
  const answer = (yes: boolean) => (to: string) => {
    asked.push(to);
    return Promise.resolve(yes);
  };
  const to = { folder: "/b" };
  expect(await moveDocumentFile(files, "mine", to, answer(false))).toBe(false);
  expect(all()).toEqual({ "/a/doc": "mine", "/b/doc": "other" });
  expect(await moveDocumentFile(files, "mine", to, answer(true))).toBe(true);
  expect(all()).toEqual({ "/b/doc": "mine", "/Trash/b/doc": "other" });
  expect(asked).toEqual(["/b/doc", "/b/doc"]);
  // With nothing there, nothing is asked.
  expect(await moveDocumentFile(files, "mine", { name: "c" }, answer(false))).toBe(true);
  expect(all()).toEqual({ "/b/c": "mine", "/Trash/b/doc": "other" });
  expect(asked).toHaveLength(2);
});

test("a document under another spelling of its name is never replaced or put in the Trash", async () => {
  const only = "Only the spelling would change.";
  const { files, all } = fakeFiles({ "/a/Strasse": "mine" });
  const never = () => Promise.reject(new Error("nobody should be asked"));
  for (const [code, reason] of [
    ["ENOTSUP", only],
    // A folder that says the name is taken, and has the document there.
    ["EEXIST", "Something there has that name already."],
  ] as const) {
    const itself = {
      ...files,
      renameById: () => Promise.reject(new YoreError(only, code)),
      stat: () => Promise.resolve({ id: "mine" }),
    } as unknown as typeof files;
    for (const to of [{ name: "Straße" }, { folder: "/A" }]) {
      const failed = await moveDocumentFile(itself, "mine", to, never).catch(
        (error: unknown) => error,
      );
      expect(failed).toMatchObject({ code });
      expect(fileFailureReason(failed)).toBe(reason);
    }
  }
  expect(all()).toEqual({ "/a/Strasse": "mine" });
});

test("an answer counts for what was asked about", async () => {
  const { files, at, all } = fakeFiles({ "/a/doc": "mine", "/a/new": "other" });
  const asked: string[] = [];
  // Another file is there by the time of the answer, and then the document
  // itself is elsewhere.
  const answers = [
    () => at.set("/a/new", "theirs"),
    () => {
      at.delete("/a/doc");
      at.set("/z/doc", "mine");
    },
  ];
  const yes = (to: string) => {
    asked.push(to);
    answers.shift()?.();
    return Promise.resolve(true);
  };
  expect(await moveDocumentFile(files, "mine", { name: "new" }, yes)).toBe(true);
  expect(asked).toEqual(["/a/new", "/a/new"]);
  expect(all()).toEqual({ "/a/new": "theirs", "/z/new": "mine" });
});

test("what was to be replaced comes back when the move fails after all", async () => {
  const { files, all, fail } = fakeFiles({ "/a/doc": "mine", "/b/doc": "other" });
  const yes = () => {
    fail("ENOSPC");
    return Promise.resolve(true);
  };
  const failed = await moveDocumentFile(files, "mine", { folder: "/b" }, yes).catch(
    (error: unknown) => error,
  );
  expect(failed).toMatchObject({ code: "ENOSPC" });
  expect(fileFailureReason(failed)).toContain("not enough room");
  expect(all()).toEqual({ "/a/doc": "mine", "/b/doc": "other" });
});

test("a name another program takes meanwhile is not written over", async () => {
  const { files, at } = fakeFiles({ "/drafts/d": "mine", "/docs/n": "one" });
  let n = 1;
  const uniqueName = () => {
    n += 1;
    // `n 2` is free when it is looked at, and taken by the time of the move.
    if (n === 2) at.set("/docs/n 2", "theirs");
    return Promise.resolve(`n ${String(n)}`);
  };
  expect(await moveToFreeName({ ...files, uniqueName }, "mine", "/docs", "n")).toBe("/docs/n 3");
  expect(at.get("/docs/n 2")).toBe("theirs");
  expect(at.get("/docs/n 3")).toBe("mine");
});
