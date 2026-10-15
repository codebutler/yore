import { expect, test } from "bun:test";
import {
  collectDirectoryUpload,
  type DirectoryEntry,
} from "./directory-upload.ts";

test("directory upload preserves nested names, duplicate base names and empty files", async () => {
  const entries: Record<string, DirectoryEntry[]> = {
    "/picked": [
      { name: "one", path: "/picked/one", type: "folder" },
      { name: "two", path: "/picked/two", type: "folder" },
      { name: "empty.bin", path: "/picked/empty.bin", type: "file" },
    ],
    "/picked/one": [
      { name: "café.bin", path: "/picked/one/café.bin", type: "file" },
    ],
    "/picked/two": [
      { name: "café.bin", path: "/picked/two/café.bin", type: "file" },
    ],
  };
  const bytes: Record<string, string> = {
    "/picked/one/café.bin": "AP+AQQ==",
    "/picked/two/café.bin": "AQID",
    "/picked/empty.bin": "",
  };
  const files = await collectDirectoryUpload(
    "/picked",
    async (path) => entries[path] || [],
    async (entry) => new Blob([Buffer.from(bytes[entry.path!]!, "base64")]),
    new AbortController().signal,
  );
  expect(files.map((file) => file.path)).toEqual([
    "one/café.bin",
    "two/café.bin",
    "empty.bin",
  ]);
  expect(
    await Promise.all(
      files.map(async (file) =>
        Buffer.from(await (file.source as Blob).arrayBuffer()).toString(
          "base64",
        ),
      ),
    ),
  ).toEqual(["AP+AQQ==", "AQID", ""]);
});

test("invalid or unreadable descendants fail the whole selection", async () => {
  await expect(
    collectDirectoryUpload(
      "/picked",
      async () => [{ name: "../escape", path: "/elsewhere", type: "file" }],
      async () => new Blob(),
      new AbortController().signal,
    ),
  ).rejects.toThrow("Invalid file entry");
  await expect(
    collectDirectoryUpload(
      "/picked",
      async () => [
        { name: "unreadable", path: "/picked/unreadable", type: "file" },
      ],
      async () => {
        throw new Error("read denied");
      },
      new AbortController().signal,
    ),
  ).rejects.toThrow("read denied");
});

test("an empty folder produces an empty upload without inventing a file", async () => {
  expect(
    await collectDirectoryUpload(
      "/picked",
      async () => [],
      async () => {
        throw new Error("no file should be read");
      },
      new AbortController().signal,
    ),
  ).toEqual([]);
});

test("cancellation stops enumeration before a later read", async () => {
  const controller = new AbortController();
  let reads = 0;
  await expect(
    collectDirectoryUpload(
      "/picked",
      async () => [
        { name: "first", path: "/picked/first", type: "file" },
        { name: "second", path: "/picked/second", type: "file" },
      ],
      async () => {
        reads++;
        controller.abort(new Error("closed"));
        return new Blob();
      },
      controller.signal,
    ),
  ).rejects.toThrow("closed");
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
    await expect(
      collectDirectoryUpload(
        "/picked",
        async () => entries,
        async (entry) => {
          if (entry.name === "second") {
            if (abort) controller.abort(new Error("closed"));
            else throw new Error("read denied");
          }
          return {
            size: 1,
            async read() {
              return Uint8Array.of(1);
            },
            async close() {
              closes++;
            },
          };
        },
        controller.signal,
      ),
    ).rejects.toThrow(abort ? "closed" : "read denied");
    expect(closes).toBe(abort ? 2 : 1);
  }
});
