import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bunRealFileOperations } from "../../../platform/native/real-files.ts";
import { bindThumbnailEngine } from "../../../platform/thumbnails.ts";
import { stat } from "../../files.ts";
import { bindFileSystem } from "../../files/internal/files-binding.ts";
import { createRealFileSystem } from "../../files/internal/real-file-system.ts";
import { thumbnailGlyph } from "./thumbnails.ts";

/** What passes for a PNG until it is decoded, with a name to know it by. */
const picture = (name: string) =>
  Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]),
    Buffer.from(`IHDR${name.padStart(6)}`),
  ]);

let root = "";
let neighbors: string | null = null;
let decoded: string[] = [];
let releases: Array<() => void> = [];

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "yore-thumbnails-")));
  neighbors = join(root, "run/neighbors");
  decoded = [];
  await mkdir(join(root, "home"), { recursive: true });
  await mkdir(join(neighbors, "Ada/Shared"), { recursive: true });
  await writeFile(join(root, "home/own.png"), picture("own"));
  await writeFile(join(neighbors, "Ada/Shared/theirs.png"), picture("theirs"));
  await symlink(join(neighbors, "Ada/Shared/theirs.png"), join(root, "home/alias.png"));
  await symlink(join(neighbors, "Ada/Shared"), join(root, "home/folder"));
  const ops = bunRealFileOperations(() => Promise.resolve(null));
  releases = [
    bindFileSystem(
      createRealFileSystem({
        ops: { ...ops, homeDirectory: () => join(root, "home") },
        appDataRoot: join(root, "app-data"),
        neighbors: () => neighbors,
      }),
    ),
    bindThumbnailEngine({
      movies: false,
      async render(source) {
        if (source.kind === "image") decoded.push((await source.bytes.text()).slice(-6));
        return { width: 1, height: 1, data: new Uint8ClampedArray(4) };
      },
    }),
  ];
});
afterEach(async () => {
  for (const release of releases) release();
  await rm(root, { recursive: true, force: true });
});

const drawn = async (path: string) => {
  const entry = await stat(path);
  if (!entry) throw new Error(`Nothing at ${path}`);
  return (await thumbnailGlyph(entry, 32)) !== null;
};

test("a neighbor's file is not read for its icon, wherever it is mounted", async () => {
  expect(await drawn(join(root, "home/own.png"))).toBe(true);
  expect(await drawn(join(root, "run/neighbors/Ada/Shared/theirs.png"))).toBe(false);
  expect(decoded).toEqual(["   own"]);
});

test("neither an alias of it nor a folder that leads there is a way to it", async () => {
  expect(await drawn(join(root, "home/alias.png"))).toBe(false);
  expect(await drawn(join(root, "home/folder/theirs.png"))).toBe(false);
  expect(decoded).toEqual([]);
});

test("the same folder is an ordinary one when no neighbor is mounted there", async () => {
  neighbors = null;
  expect(await drawn(join(root, "home/alias.png"))).toBe(true);
  expect(decoded).toEqual(["theirs"]);
});
