import { required as requiredLine } from "../../../std/testing/required.ts";
import { expect, test } from "bun:test";
import {
  exportDiskJournalTransfer,
  parseDiskJournalTransfer,
  type DiskJournalChunk,
} from "./disk-journal-transfer.ts";

function record(line: string): Record<string, unknown> {
  const value: unknown = JSON.parse(line);
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Expected a transfer record");
  return value as Record<string, unknown>;
}

const mmu = "/Home/Library/Linux/disks/vdb.journal/frame-00000001/chunk-00000000";
const nommu = "/Home/Library/Linux/disks/vdb-nommu.journal/frame-00000001/chunk-00000000";

async function* source(rows: DiskJournalChunk[]) {
  for (const row of rows) yield Promise.resolve(row);
}

async function encode(rows: DiskJournalChunk[]): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  for await (const part of exportDiskJournalTransfer(source(rows))) parts.push(part);
  return new Uint8Array(await new Blob(parts).arrayBuffer());
}

async function* sliced(bytes: Uint8Array): AsyncGenerator<Uint8Array> {
  for (let index = 0; index < bytes.length; index += 13)
    yield Promise.resolve(bytes.subarray(index, index + 13));
}

async function consume(bytes: Uint8Array): Promise<void> {
  for await (const _ of parseDiskJournalTransfer(sliced(bytes))) {
    // Completion validates the final chain and count.
  }
}

test("Linux disk transfer streams two modes and verifies their bytes and final chain", async () => {
  const bytes = await encode([
    { mode: "mmu", path: mmu, blob: new Blob([new Uint8Array([0, 255, 1])]) },
    { mode: "nommu", path: nommu, blob: new Blob(["another chunk"]) },
  ]);
  const parser = parseDiskJournalTransfer(sliced(bytes));
  const first = await parser.next();
  const second = await parser.next();
  const end = await parser.next();
  expect(first.done).toBe(false);
  if (first.done || second.done || !end.done)
    throw new Error("Expected two chunks and a transfer receipt");
  expect([...new Uint8Array(await first.value.blob.arrayBuffer())]).toEqual([0, 255, 1]);
  expect(second.value.mode).toBe("nommu");
  expect(await second.value.blob.text()).toBe("another chunk");
  expect(end.done).toBe(true);
  expect(end.value.count).toBe(2);
  expect(end.value.sha256).toMatch(/^[0-9a-f]{64}$/);
});

test("a changed, truncated, duplicate or mislocated chunk cannot complete the transfer", async () => {
  const bytes = await encode([{ mode: "mmu", path: mmu, blob: new Blob(["record bytes"]) }]);
  const lines = new TextDecoder().decode(bytes).trimEnd().split("\n");
  const changed = record(lines[1]);
  changed.data = "ZGFtYWdlZA==";
  const damaged = new TextEncoder().encode(
    [lines[0], JSON.stringify(changed), lines[2]].join("\n"),
  );
  {
    expect(consume(damaged)).rejects.toThrow("digest or size differs");
    await Promise.resolve();
  }
  {
    expect(
      consume(new TextEncoder().encode(requiredLine(lines[0], "journal header fixture") + "\n")),
    ).rejects.toThrow("incomplete");
    await Promise.resolve();
  }
  const moved = record(lines[1]);
  if (typeof moved.path !== "string") throw new Error("Expected a chunk path");
  moved.path = moved.path.replace("frame-00000001", "frame-00000002");
  {
    expect(
      consume(new TextEncoder().encode([lines[0], JSON.stringify(moved), lines[2]].join("\n"))),
    ).rejects.toThrow("digest or count differs");
    await Promise.resolve();
  }
  {
    expect(
      encode([
        { mode: "mmu", path: mmu, blob: new Blob(["a"]) },
        { mode: "mmu", path: mmu, blob: new Blob(["b"]) },
      ]),
    ).rejects.toThrow("duplicate");
    await Promise.resolve();
  }
  {
    expect(encode([{ mode: "mmu", path: "..", blob: new Blob(["x"]) }])).rejects.toThrow(
      "chunk path",
    );
    await Promise.resolve();
  }
});
