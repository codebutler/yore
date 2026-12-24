import { expect, test } from "bun:test";
import { YoreError } from "../../../std/errors.ts";
import { fileFailureReason, moveDocumentFile, moveToFreeName } from "./document-move.ts";

/** Files by path, moved as the desktop's own are. */
function fakeFiles(paths: Record<string, string>) {
  const at = new Map(Object.entries(paths));
  let failNext: string | null = null;
  return {
    at,
    fail: (code: string) => {
      failNext = code;
    },
    move: (from: string, to: string) => {
      const body = at.get(from);
      const code = at.has(to) ? "EEXIST" : body === undefined ? "ENOENT" : failNext;
      if (code !== null || body === undefined)
        return Promise.reject(new YoreError(`${String(code)}: ${to}`, code ?? "ENOENT"));
      at.delete(from);
      at.set(to, body);
      return Promise.resolve({ path: to });
    },
    moveToTrash: (path: string) => {
      at.set(`/Trash${path}`, at.get(path) ?? "");
      at.delete(path);
      return Promise.resolve(`/Trash${path}`);
    },
    restoreFromTrash: (path: string) => {
      at.set(path.slice("/Trash".length), at.get(path) ?? "");
      at.delete(path);
      return Promise.resolve(path.slice("/Trash".length));
    },
  };
}

test("a document is moved over another only when the user says so, and that one is in the Trash", async () => {
  const files = fakeFiles({ "/a/doc": "mine", "/b/doc": "other" });
  const asked: string[] = [];
  const answer = (yes: boolean) => (to: string) => {
    asked.push(to);
    return Promise.resolve(yes);
  };
  expect(await moveDocumentFile(files, "/a/doc", "/b/doc", answer(false))).toBe(false);
  expect(Object.fromEntries(files.at)).toEqual({ "/a/doc": "mine", "/b/doc": "other" });
  expect(await moveDocumentFile(files, "/a/doc", "/b/doc", answer(true))).toBe(true);
  expect(Object.fromEntries(files.at)).toEqual({ "/b/doc": "mine", "/Trash/b/doc": "other" });
  expect(asked).toEqual(["/b/doc", "/b/doc"]);
  // With nothing there, nothing is asked.
  expect(await moveDocumentFile(files, "/b/doc", "/c", answer(false))).toBe(true);
  expect(asked).toHaveLength(2);
});

test("a document under another spelling of its name is never replaced or put in the Trash", async () => {
  const only = "Only the capitals would change.";
  for (const [to, code] of [
    ["/a/Doc", "ENOTSUP"],
    ["/A/doc", "EEXIST"],
  ] as const) {
    const files = fakeFiles({ "/a/doc": "mine" });
    const move = () => Promise.reject(new YoreError(only, code));
    const never = () => Promise.reject(new Error("nobody should be asked"));
    const failed = await moveDocumentFile({ ...files, move }, "/a/doc", to, never).catch(
      (error: unknown) => error,
    );
    expect(failed).toMatchObject({ code });
    if (code === "ENOTSUP") expect(fileFailureReason(failed)).toBe(only);
    expect(Object.fromEntries(files.at)).toEqual({ "/a/doc": "mine" });
  }
});

test("what was to be replaced comes back when the move fails after all", async () => {
  const files = fakeFiles({ "/a/doc": "mine", "/b/doc": "other" });
  const yes = () => {
    files.fail("ENOSPC");
    return Promise.resolve(true);
  };
  const failed = await moveDocumentFile(files, "/a/doc", "/b/doc", yes).catch(
    (error: unknown) => error,
  );
  expect(failed).toMatchObject({ code: "ENOSPC" });
  expect(fileFailureReason(failed)).toContain("not enough room");
  expect(Object.fromEntries(files.at)).toEqual({ "/a/doc": "mine", "/b/doc": "other" });
});

test("a name another program takes meanwhile is not written over", async () => {
  const files = fakeFiles({ "/drafts/d": "mine", "/docs/n": "one" });
  let n = 1;
  const uniqueName = () => {
    n += 1;
    // `n 2` is free when it is looked at, and taken by the time of the move.
    if (n === 2) files.at.set("/docs/n 2", "theirs");
    return Promise.resolve(`n ${String(n)}`);
  };
  expect(await moveToFreeName({ ...files, uniqueName }, "/drafts/d", "/docs", "n")).toBe(
    "/docs/n 3",
  );
  expect(files.at.get("/docs/n 2")).toBe("theirs");
  expect(files.at.get("/docs/n 3")).toBe("mine");
});
