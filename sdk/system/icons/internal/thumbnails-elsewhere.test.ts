import { afterAll, beforeEach, expect, test } from "bun:test";
import {
  bindThumbnailEngine,
  DrawingOverrun,
  type ThumbnailSource,
} from "../../../platform/thumbnails.ts";
import { bindFileSystem, type FileSystemHost } from "../../files/internal/files-binding.ts";
import type { ThumbnailAsk } from "../../files/internal/file-thumbnail.ts";
import { thumbnailForNeighbor, thumbnailGlyph } from "./thumbnails.ts";

/** What the file system answers for a path; undefined: it makes none. */
let makes: (path: string, ask: ThumbnailAsk) => Promise<Blob | null | undefined>;
let read: string[] = [];
let drawn: ThumbnailSource[] = [];
let trusted: boolean[] = [];
let fails: Error | null = null;

function png(width: number, height: number): Blob {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
  new DataView(bytes.buffer).setUint32(16, width);
  new DataView(bytes.buffer).setUint32(20, height);
  return new Blob([bytes]);
}
let content = png(10, 10);
let reading = Promise.resolve();

const undo = [
  bindFileSystem({
    thumbnail: (path: string, ask: ThumbnailAsk) => makes(path, ask),
    async readBlob(path: string) {
      read.push(path);
      await reading;
      return content;
    },
    resolveAlias: () => Promise.resolve({ type: "image", id: "target", path: "/Home/target" }),
  } as unknown as FileSystemHost),
  bindThumbnailEngine({
    movies: true,
    render(source, px, options) {
      drawn.push(source);
      trusted.push(!options?.untrusted);
      if (fails) return Promise.reject(fails);
      return Promise.resolve({ width: px, height: px, data: new Uint8ClampedArray(px * px * 4) });
    },
  }),
];
afterAll(() => {
  for (const one of undo) one();
});
beforeEach(() => {
  read = [];
  drawn = [];
  trusted = [];
  fails = null;
  content = png(10, 10);
  makes = () => Promise.resolve(undefined);
});
let files = 0;
const file = (type = "image") => {
  const path = `/Home/${String(++files)}`;
  return { type, path, id: path, modifiedAt: 1 };
};

test("a file here is read and drawn once", async () => {
  const one = file();
  expect(await thumbnailGlyph(one, 24)).toMatchObject({ pixels: { width: 24 } });
  await thumbnailGlyph(one, 24);
  expect(read).toEqual([one.path]);
  expect(drawn).toHaveLength(1);
});

test("what a file is drawn from for a neighbor is told by its first bytes", async () => {
  const kind = async (type: string, bytes: Blob) => {
    content = bytes;
    drawn = [];
    await thumbnailForNeighbor(file(type), 64);
    return drawn[0]?.kind ?? null;
  };
  const movie = new Blob(["\0\0\0\x20ftypisom", new Uint8Array(5000)]);
  expect(await kind("file", png(9, 9))).toBe("image");
  expect(await kind("movie", png(9, 9))).toBe("image");
  expect(await kind("file", movie)).toBe("video");
  expect(await kind("image", movie)).toBe("video");
  expect(await kind("file", new Blob(["Milk, ", "é".repeat(4000)]))).toBe("text");
  expect(await kind("page", new Blob(["<p>".repeat(9000)]))).toBe("text");
  expect(drawn[0]?.kind === "text" && drawn[0].bytes.size).toBe(8192);
  // The engine is told that these are not to be trusted: it refuses what it
  // cannot measure, and a playlist is no movie.
  expect(await kind("movie", new Blob(["#EXTM3U\nhttp://example.invalid/a.ts"]))).toBe("image");
  expect(await kind("file", new Blob(["<svg xmlns='http://www.w3.org/2000/svg'/>"]))).toBe("image");
  expect(await kind("file", new Blob([png(9, 9), new Uint8Array(20 * 1024 * 1024)]))).toBeNull();
  expect(trusted.some(Boolean)).toBe(false);
});

test("a file elsewhere is never read: its own picture, or none", async () => {
  const made = new Blob(["small"]);
  makes = () => Promise.resolve(made);
  expect(await thumbnailGlyph(file(), 24)).toMatchObject({ pixels: { width: 24 } });
  expect(drawn).toEqual([{ kind: "image", bytes: made, finished: true }]);
  expect(trusted).toEqual([false]);
  makes = () => Promise.resolve(null);
  expect(await thumbnailGlyph(file(), 24)).toBeNull();
  makes = () => Promise.reject(new Error("busy"));
  const later = file();
  expect(await thumbnailGlyph(later, 24)).toBeNull();
  // Busy is not an answer: it is asked again.
  makes = () => Promise.resolve(made);
  expect(await thumbnailGlyph(later, 24)).not.toBeNull();
  expect(read).toEqual([]);
});

test("an alias shows its target here, and nothing when it is itself elsewhere", async () => {
  expect(await thumbnailGlyph(file("alias"), 24)).not.toBeNull();
  expect(read).toEqual(["/Home/target"]);
  makes = () => Promise.resolve(null);
  expect(await thumbnailGlyph(file("alias"), 24)).toBeNull();
  expect(read).toHaveLength(1);
});

test("who waits for a picture elsewhere can stop waiting, and slow ones hold up none here", async () => {
  const waits: AbortSignal[] = [];
  makes = (path, ask) => {
    if (!path.startsWith("/Home/slow")) return Promise.resolve(undefined);
    waits.push(ask.signal);
    return new Promise((_, reject) => {
      ask.signal.addEventListener("abort", () => {
        reject(new Error("dropped"));
      });
    });
  };
  const tiles = [1, 2, 3].map(() => new AbortController());
  const slow = tiles.map((tile, n) =>
    thumbnailGlyph(
      { ...file(), path: `/Home/slow${String(n % 2)}`, id: String(n % 2) },
      24,
      tile.signal,
    ),
  );
  expect(await thumbnailGlyph(file(), 24)).not.toBeNull();
  // Two tiles want the first, one the second.
  tiles[0]?.abort();
  expect(waits.map((signal) => signal.aborted)).toEqual([false, false]);
  tiles[1]?.abort();
  tiles[2]?.abort();
  expect(waits.map((signal) => signal.aborted)).toEqual([true, true]);
  expect(await Promise.all(slow)).toEqual([null, null, null]);
});

test("files here nobody waits for any more are passed over, and the rest still drawn", async () => {
  let go = () => {};
  reading = new Promise((resolve) => (go = resolve));
  const busy = [thumbnailGlyph(file(), 24), thumbnailGlyph(file(), 24)];
  const gone = new AbortController();
  const dropped = [1, 2, 3].map(() => thumbnailGlyph(file(), 24, gone.signal));
  const last = thumbnailGlyph(file(), 24);
  await new Promise((resolve) => setTimeout(resolve, 5));
  expect(read).toHaveLength(2);
  gone.abort();
  go();
  expect(await Promise.all(dropped)).toEqual([null, null, null]);
  for (const one of [...busy, last]) expect(await one).not.toBeNull();
  expect(read).toHaveLength(3);
});

test("a drawing that took too long is not tried again until the file changes", async () => {
  const one = file();
  fails = new DrawingOverrun();
  expect(await thumbnailGlyph(one, 24)).toBeNull();
  // Nor at another size, nor for a neighbor.
  expect(await thumbnailGlyph(one, 48)).toBeNull();
  expect(await thumbnailForNeighbor(one, 64)).toBeNull();
  expect(drawn).toHaveLength(1);
  // One a neighbor asked for tells who asked, once.
  const two = file();
  expect(await thumbnailForNeighbor(two, 64).catch((error: unknown) => error)).toBe(fails);
  expect(await thumbnailForNeighbor(two, 64)).toBeNull();
  expect(await thumbnailGlyph(two, 24)).toBeNull();
  expect(drawn).toHaveLength(2);
  fails = null;
  expect(await thumbnailGlyph({ ...one, modifiedAt: 2 }, 24)).not.toBeNull();
});

test("a neighbor that is busy is asked again the next time", async () => {
  const one = file();
  makes = () => Promise.reject(Object.assign(new Error("busy"), { code: "EBUSY" }));
  expect(await thumbnailGlyph(one, 24).catch(() => null)).toBeNull();
  makes = () => Promise.resolve(png(8, 8));
  expect(await thumbnailGlyph(one, 24)).not.toBeNull();
  expect(read).toEqual([]);
});

test("a drawing that failed otherwise is tried again", async () => {
  const one = file();
  fails = new Error("the worker went away");
  expect(await thumbnailGlyph(one, 24).catch(() => null)).toBeNull();
  fails = null;
  expect(await thumbnailGlyph(one, 24)).not.toBeNull();
});
