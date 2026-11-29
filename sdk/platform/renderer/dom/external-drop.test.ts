import { expect, test } from "bun:test";
import { snapshotExternalDrop } from "./external-drop.ts";

function file(name: string, bytes: Uint8Array): FileSystemEntry {
  return {
    name,
    isDirectory: false,
    file: (resolve: (value: File) => void) => {
      resolve(new File([bytes], name));
    },
  } as unknown as FileSystemEntry;
}
function directory(name: string, batches: FileSystemEntry[][]): FileSystemEntry {
  return {
    name,
    isDirectory: true,
    createReader: () => {
      let index = 0;
      return {
        readEntries: (resolve: (entries: FileSystemEntry[]) => void) => {
          resolve(batches[index++] ?? []);
        },
      };
    },
  } as unknown as FileSystemEntry;
}
function transfer(entries: FileSystemEntry[]): DataTransfer {
  return {
    items: entries.map((entry) => ({ kind: "file", webkitGetAsEntry: () => entry })),
  } as unknown as DataTransfer;
}

test("browser directory snapshots drain every readEntries batch and keep empty directories", async () => {
  const bytes = new Uint8Array([0, 255, 3]);
  expect(
    await snapshotExternalDrop(
      transfer([directory("Folder", [[file("é.bin", bytes)], [directory("empty", [])], []])]),
    ),
  ).toEqual([
    {
      name: "Folder",
      children: [
        { name: "é.bin", mime: "application/octet-stream", bytes },
        { name: "empty", children: [] },
      ],
    },
  ]);
});

test("an unreadable directory child rejects the batch instead of delivering partial success", async () => {
  const failure = new Error("permission denied");
  const broken = {
    name: "broken",
    isDirectory: true,
    createReader: () => ({
      readEntries: (_resolve: unknown, reject: (error: Error) => void) => {
        reject(failure);
      },
    }),
  } as unknown as FileSystemEntry;
  try {
    await snapshotExternalDrop(transfer([file("valid", new Uint8Array()), broken]));
    throw new Error("expected rejection");
  } catch (error) {
    expect(error).toBeInstanceOf(AggregateError);
    expect((error as AggregateError).errors).toEqual([failure]);
  }
});
