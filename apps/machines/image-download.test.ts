// Downloading a disk image into a real folder: what it asks for, what it
// keeps when it is cut off, and what it goes on from.
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { appendFile, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bunRealFileOperations } from "../../sdk/platform/native/real-files.ts";
import { bindFileSystem } from "../../sdk/system/files/internal/files-binding.ts";
import { createRealFileSystem } from "../../sdk/system/files/internal/real-file-system.ts";
import {
  downloadImage,
  getInstalledImage,
  IMAGE_FILE,
  imageStoreId,
  installedBytes,
  machinesDir,
  quotaShortfall,
} from "./image-store.ts";

const CHUNK = 256;
const SIZE = 40 * CHUNK + 17;
const IMAGE = Uint8Array.from({ length: SIZE }, (_, i) => (i * 7) % 251);
const asset = {
  url: "https://images.test/dos.img",
  size: SIZE,
  chunkSize: CHUNK,
  name: "DOS",
};

let root = "";
const cleanups: Array<() => void> = [];
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "yore-image-")));
  cleanups.push(
    bindFileSystem(
      createRealFileSystem({
        closed: { yore: [] },
        ops: { ...bunRealFileOperations(() => Promise.resolve(null)), homeDirectory: () => root },
        appDataRoot: join(root, "data"),
      }),
    ),
  );
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  await rm(root, { recursive: true, force: true });
});

/** The host's parts, each padded to a whole one; `cut` ends the connection. */
function host(cut = Infinity) {
  const asked: number[] = [];
  const fetched = spyOn(globalThis, "fetch").mockImplementation(((url: string) => {
    const start = Number(/-(\d+)-\d+\.img$/.exec(url)?.[1]);
    asked.push(start / CHUNK);
    if (start / CHUNK >= cut) return Promise.reject(new Error("The connection was lost"));
    const part = new Uint8Array(CHUNK);
    part.set(IMAGE.subarray(start, start + CHUNK));
    return Promise.resolve(new Response(part));
  }) as typeof fetch);
  const restore = () => {
    fetched.mockRestore();
  };
  cleanups.push(restore);
  return { asked, restore };
}

test("an image that was cut off goes on from the last whole part", async () => {
  expect(await quotaShortfall(SIZE)).toBe(null);
  expect(await quotaShortfall(Number.MAX_SAFE_INTEGER)).toContain("Not enough disk space");

  const first = host(35);
  const error = await downloadImage(asset).catch((reason: unknown) => reason);
  expect(String(error)).toContain("The connection was lost");
  first.restore();
  // Parts are written 32 at a time.
  expect(await installedBytes(asset)).toBe(32 * CHUNK);
  expect(await getInstalledImage(asset.url)).toBe(null);

  // The computer went off in the middle of a part.
  const file = join(machinesDir(), imageStoreId(asset.url), IMAGE_FILE);
  await appendFile(file, "half a part");
  const second = host();
  const progress: number[] = [];
  await downloadImage(asset, {
    onProgress: (p) => {
      progress.push(p.loaded);
    },
  });
  expect(Math.min(...second.asked)).toBe(32);
  expect(progress.at(0)).toBe(32 * CHUNK);
  expect(progress.at(-1)).toBe(SIZE);
  expect(new Uint8Array(await readFile(file))).toEqual(IMAGE);
  expect((await getInstalledImage(asset.url))?.size).toBe(SIZE);
});

test("an image of the same address but another size starts from its beginning", async () => {
  host().restore();
  const old = spyOn(globalThis, "fetch").mockImplementation((() =>
    Promise.resolve(new Response(new Uint8Array(CHUNK).fill(255)))) as unknown as typeof fetch);
  await downloadImage({ ...asset, size: 10 * CHUNK });
  old.mockRestore();
  const { asked } = host();
  await downloadImage(asset);
  expect(Math.min(...asked)).toBe(0);
  const file = join(machinesDir(), imageStoreId(asset.url), IMAGE_FILE);
  expect(new Uint8Array(await readFile(file))).toEqual(IMAGE);
});
