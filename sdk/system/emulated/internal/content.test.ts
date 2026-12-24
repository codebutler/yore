import { expect, test } from "bun:test";
import { diskBlob } from "../../../std/testing/disk-blob.ts";
import { Sha256 } from "../../packages/internal/verify.ts";
import type { ContentPart } from "../../emulated.ts";
import { contentSource, digestOfParts } from "./content.ts";

/** The digest as a worker makes it, from pieces of at most `most` bytes. */
async function inPieces(parts: readonly ContentPart[], most: number): Promise<string> {
  const source = contentSource(parts);
  const hash = new Sha256();
  for (let at = 0; at < source.size; ) {
    const piece = await source.read(at, most);
    expect(piece.length).toBeGreaterThan(0);
    expect(piece.length).toBeLessThanOrEqual(most);
    // A worker gets the piece and nothing of the rest.
    expect(piece.buffer.byteLength).toBe(piece.length);
    hash.update(piece);
    at += piece.length;
  }
  return hash.digest();
}

const cases: readonly (readonly ContentPart[])[] = [
  ["abc"],
  [],
  [""],
  ["ab", "c"],
  ["", "é", new Uint8Array([1, 2, 3])],
  [new Blob(["a longer fork of a file"]), new Uint8Array(200).fill(7), "APPL/ttxt"],
  [diskBlob("a file on the disk"), "AppleDouble"],
];

test("a digest is the same from pieces and from all the bytes", async () => {
  for (const parts of cases)
    for (const most of [2, 7, 64, 4096])
      expect(await inPieces(parts, most)).toBe(await digestOfParts(parts));
});

test("a file of one part has the digest of its bytes", async () => {
  expect(await digestOfParts([new Blob(["abc"])])).toBe(
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  );
  // Of more: each after its length.
  expect(await digestOfParts(["ab", "c"])).toBe(await digestOfParts(["2:ab1:c"]));
});
