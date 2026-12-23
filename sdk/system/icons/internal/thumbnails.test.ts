import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { bunRealFileOperations } from "../../../platform/native/real-files.ts";
import { bindThumbnailEngine } from "../../../platform/thumbnails.ts";
import { required } from "../../../std/testing/required.ts";
import { bindAppRuntime } from "../../apps.ts";
import { createAppRuntime } from "../../apps/internal/app-runtime.ts";
import { list, stat } from "../../files.ts";
import { upgradeGlyphSpecWhenDetected } from "../../icons.ts";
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
let opened: string[] = [];
let releases: Array<() => void> = [];

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "yore-thumbnails-")));
  neighbors = join(root, "run/neighbors");
  decoded = [];
  opened = [];
  await mkdir(join(root, "home"), { recursive: true });
  await mkdir(join(neighbors, "Ada/Shared"), { recursive: true });
  await writeFile(join(root, "home/own.png"), picture("own"));
  await writeFile(join(neighbors, "Ada/Shared/theirs.png"), picture("theirs"));
  // Of no known type by their names: their first bytes say.
  await writeFile(join(root, "home/own"), picture("own"));
  await writeFile(join(neighbors, "Ada/Shared/theirs"), picture("theirs"));
  await symlink(join(neighbors, "Ada/Shared/theirs.png"), join(root, "home/alias.png"));
  await symlink(join(neighbors, "Ada/Shared"), join(root, "home/folder"));
  const ops = bunRealFileOperations(() => Promise.resolve(null));
  releases = [
    bindFileSystem(
      createRealFileSystem({
        ops: {
          ...ops,
          homeDirectory: () => join(root, "home"),
          read(path) {
            opened.push(path);
            return ops.read(path);
          },
          readRange(path, at, count) {
            opened.push(path);
            return required(ops.readRange?.(path, at, count), "readRange");
          },
        },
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

test("nor are its first bytes, to tell what it is", async () => {
  releases.push(
    bindAppRuntime(
      createAppRuntime({
        catalog: {},
        events: { processesChanged() {}, servicesChanged() {}, onWindowClosed: () => () => {} },
        scheduling: {
          setTimeout,
          clearTimeout,
          setInterval,
          clearInterval,
          scheduleFrame: () => () => {},
        },
        windows: { showHideMilliseconds: 0, close: () => Promise.resolve(true) },
        createFactoryContext: () => {
          throw new Error("No app starts here");
        },
        loadDevelopmentHost: () => Promise.reject(new Error("No development here")),
      }),
    ),
  );
  // From a folder's listing, which reads no file.
  const told = async (path: string) => {
    const entry = required(
      (await list(dirname(path))).find((each) => each.path === path),
      path,
    );
    return new Promise((done) => {
      upgradeGlyphSpecWhenDetected(entry, done);
      setTimeout(done, 1000, null);
    });
  };
  const theirs = join(root, "run/neighbors/Ada/Shared/theirs");
  const [own, neighbors] = await Promise.all([told(join(root, "home/own")), told(theirs)]);
  expect(own).toBe("px-image");
  expect(neighbors).toBeNull();
  expect(opened).toEqual([join(root, "home/own")]);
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
