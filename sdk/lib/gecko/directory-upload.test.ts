import { fixturePromise } from "../../std/testing/promise.ts";
import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { collectDirectoryUpload, type DirectoryEntry } from "./directory-upload.ts";

test("directory upload preserves nested names, duplicate base names and empty files", async () => {
  const entries: Partial<Record<string, DirectoryEntry[]>> = {
    "/picked": [
      { name: "one", path: "/picked/one", type: "folder" },
      { name: "two", path: "/picked/two", type: "folder" },
      { name: "empty.bin", path: "/picked/empty.bin", type: "file" },
    ],
    "/picked/one": [{ name: "café.bin", path: "/picked/one/café.bin", type: "file" }],
    "/picked/two": [{ name: "café.bin", path: "/picked/two/café.bin", type: "file" }],
  };
  const bytes: Record<string, string> = {
    "/picked/one/café.bin": "AP+AQQ==",
    "/picked/two/café.bin": "AQID",
    "/picked/empty.bin": "",
  };
  const files = await collectDirectoryUpload(
    "/picked",
    (path) => fixturePromise(() => entries[path] ?? []),
    (entry) =>
      fixturePromise(
        () =>
          new Blob([
            Buffer.from(
              bytes[requireFixture(entry.path, "directory-upload.test.ts:22: expected entry.path")],
              "base64",
            ),
          ]),
      ),
    new AbortController().signal,
  );
  expect(files.map((file) => file.path)).toEqual(["one/café.bin", "two/café.bin", "empty.bin"]);
  expect(
    await Promise.all(
      files.map(async (file) =>
        Buffer.from(await (file.source as Blob).arrayBuffer()).toString("base64"),
      ),
    ),
  ).toEqual(["AP+AQQ==", "AQID", ""]);
});

test("invalid or unreadable descendants fail the whole selection", async () => {
  {
    expect(
      collectDirectoryUpload(
        "/picked",
        () => fixturePromise(() => [{ name: "../escape", path: "/elsewhere", type: "file" }]),
        () => fixturePromise(() => new Blob()),
        new AbortController().signal,
      ),
    ).rejects.toThrow("Invalid file entry");
    await Promise.resolve();
  }
  {
    expect(
      collectDirectoryUpload(
        "/picked",
        () =>
          fixturePromise(() => [{ name: "unreadable", path: "/picked/unreadable", type: "file" }]),
        () => {
          return fixturePromise(() => {
            throw new Error("read denied");
          });
        },
        new AbortController().signal,
      ),
    ).rejects.toThrow("read denied");
    await Promise.resolve();
  }
});

test("an empty folder produces an empty upload without inventing a file", async () => {
  expect(
    await collectDirectoryUpload(
      "/picked",
      () => fixturePromise(() => []),
      () => {
        return fixturePromise(() => {
          throw new Error("no file should be read");
        });
      },
      new AbortController().signal,
    ),
  ).toEqual([]);
});

test("cancellation stops enumeration before a later read", async () => {
  const controller = new AbortController();
  let reads = 0;
  {
    expect(
      collectDirectoryUpload(
        "/picked",
        () =>
          fixturePromise(() => [
            { name: "first", path: "/picked/first", type: "file" },
            { name: "second", path: "/picked/second", type: "file" },
          ]),
        () => {
          return fixturePromise(() => {
            reads++;
            controller.abort(new Error("closed"));
            return new Blob();
          });
        },
        controller.signal,
      ),
    ).rejects.toThrow("closed");
    await Promise.resolve();
  }
  expect(reads).toBe(1);
});

test("failed or cancelled enumeration closes readers already opened", async () => {
  for (const abort of [false, true]) {
    const controller = new AbortController();
    let closes = 0;
    const entries = [
      { name: "first", path: "/picked/first", type: "file" },
      { name: "second", path: "/picked/second", type: "file" },
    ];
    {
      expect(
        collectDirectoryUpload(
          "/picked",
          () => fixturePromise(() => entries),
          (entry) => {
            return fixturePromise(() => {
              if (entry.name === "second") {
                if (abort) controller.abort(new Error("closed"));
                else throw new Error("read denied");
              }
              return {
                size: 1,
                read() {
                  return fixturePromise(() => {
                    return Uint8Array.of(1);
                  });
                },
                close() {
                  return fixturePromise(() => {
                    closes++;
                  });
                },
              };
            });
          },
          controller.signal,
        ),
      ).rejects.toThrow(abort ? "closed" : "read denied");
      await Promise.resolve();
    }
    expect(closes).toBe(abort ? 2 : 1);
  }
});

test("what a symbolic link in the folder leads to is not uploaded", async () => {
  const link = { type: "file", linkTarget: "/elsewhere" };
  const files = await collectDirectoryUpload(
    "/picked",
    () =>
      fixturePromise(() => [
        { name: "key", path: "/picked/key", ...link },
        { name: "up", path: "/picked/up", ...link, type: "folder" },
        { name: "own", path: "/picked/own", type: "file" },
      ]),
    () => fixturePromise(() => new Blob([])),
    new AbortController().signal,
  );
  expect(files.map((file) => file.path)).toEqual(["own"]);
});
