import { required as requiredLine } from "../../../std/testing/required.ts";
import { expect, test } from "bun:test";
import {
  exportLocalMediaTransfer,
  mediaSha256,
  parseLocalMediaTransfer,
  type LocalMediaEntry,
} from "./local-media-transfer.ts";

function record(line: string): Record<string, unknown> {
  const value: unknown = JSON.parse(line);
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Expected a transfer record");
  return value as Record<string, unknown>;
}

const origin = "https://browser.example";

async function encode(bytes: Uint8Array): Promise<{ url: string; encoded: Uint8Array }> {
  const sha = await mediaSha256(new Uint8Array(bytes));
  const url = origin + "/pc/media/" + sha;
  const rows: LocalMediaEntry[] = [{ url, mime: "image/png", blob: new Blob([bytes]) }];
  const parts: Uint8Array[] = [];
  for await (const part of exportLocalMediaTransfer(
    origin,
    (async function* () {
      for (const row of rows) yield Promise.resolve(row);
    })(),
  ))
    parts.push(part);
  return { url, encoded: new Uint8Array(await new Blob(parts).arrayBuffer()) };
}

async function* sliced(bytes: Uint8Array) {
  for (let index = 0; index < bytes.length; index += 11)
    yield Promise.resolve(bytes.subarray(index, index + 11));
}

async function consume(bytes: Uint8Array): Promise<void> {
  for await (const _ of parseLocalMediaTransfer(sliced(bytes))) {
    // Consume to verify the end record.
  }
}

test("local media transfer preserves bytes, MIME and exact browser URL", async () => {
  const { url, encoded } = await encode(new Uint8Array([0, 255, 1, 2]));
  const parser = parseLocalMediaTransfer(sliced(encoded));
  const first = await parser.next();
  const end = await parser.next();
  if (first.done || !end.done) throw new Error("Expected one media entry and a transfer receipt");
  expect(first.value.url).toBe(url);
  expect(first.value.mime).toBe("image/png");
  expect([...new Uint8Array(await first.value.blob.arrayBuffer())]).toEqual([0, 255, 1, 2]);
  expect(end.done).toBe(true);
  expect(end.value.count).toBe(1);
  expect(end.value.origin).toBe(origin);
});

test("changed bytes, URL or final chain cannot complete local media transfer", async () => {
  const { encoded } = await encode(new Uint8Array([1, 2, 3]));
  const lines = new TextDecoder().decode(encoded).trimEnd().split("\n");
  const changed = record(lines[1]);
  changed.data = "BAUG";
  {
    expect(
      consume(new TextEncoder().encode([lines[0], JSON.stringify(changed), lines[2]].join("\n"))),
    ).rejects.toThrow("bytes or digest differ");
    await Promise.resolve();
  }
  changed.data = record(lines[1]).data;
  changed.mime = "image/jpeg";
  {
    expect(
      consume(new TextEncoder().encode([lines[0], JSON.stringify(changed), lines[2]].join("\n"))),
    ).rejects.toThrow("digest or count differs");
    await Promise.resolve();
  }
  if (typeof changed.sha256 !== "string") throw new Error("Expected a media digest");
  changed.url = "https://other.example/media/" + changed.sha256;
  {
    expect(
      consume(new TextEncoder().encode([lines[0], JSON.stringify(changed), lines[2]].join("\n"))),
    ).rejects.toThrow("Invalid local media URL");
    await Promise.resolve();
  }
  {
    expect(
      consume(new TextEncoder().encode(requiredLine(lines[0], "journal header fixture") + "\n")),
    ).rejects.toThrow("incomplete");
    await Promise.resolve();
  }
});
