// Installing a disc where the files are the computer's own: the download is a
// file on the disk from its first bytes, and the installed disc is not
// touched until the new one is right.
import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bunRealFileOperations } from "../../../platform/native/real-files.ts";
import { bindTestStorage } from "../../../platform/storage-test-fixture.ts";
import * as files from "../../files.ts";
import { bindFileSystem } from "../../files/internal/files-binding.ts";
import { createMemoryRealFileRecords } from "../../files/internal/real-file-records.ts";
import { createRealFileSystem } from "../../files/internal/real-file-system.ts";
import { discPath, discsDir } from "./discs.ts";
import { installCore, type InstallDeps, type InstallerUI } from "./install.ts";
import type { PackageEntry } from "./registry.ts";
import { sha256Hex, verifyBlob } from "./verify.ts";
import { openReadSource } from "../../files/internal/open-read-source.ts";
import { bindWorkerHost } from "../../../platform/worker-host.ts";
import { nativeWorkerHost } from "../../../platform/native/worker-host.ts";

let root = "";
let free = Number.MAX_SAFE_INTEGER;
const cleanups: Array<() => unknown> = [];
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "yore-disc-")));
  free = 1e12;
  cleanups.push(
    bindWorkerHost(nativeWorkerHost),
    bindTestStorage(new Map()),
    bindFileSystem(
      createRealFileSystem({
        closed: { yore: [] },
        ops: {
          ...bunRealFileOperations(() => Promise.resolve(null)),
          // A disc is not read whole, to check it either.
          read: async (path) => {
            if ((await stat(path)).size > CHUNK) throw new Error(`${path} was read whole`);
            return new Uint8Array(await readFile(path));
          },
          homeDirectory: () => root,
          space: () => Promise.resolve({ free, total: 1e13 }),
        },
        appDataRoot: join(root, "data"),
        records: createMemoryRealFileRecords(),
      }),
    ),
  );
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await rm(root, { recursive: true, force: true });
});

const CHUNK = 3 * 1024 * 1024;
const disc = (fill: number) => new Uint8Array(3 * CHUNK).fill(fill);

async function entryOf(bytes: Uint8Array, version: number): Promise<PackageEntry> {
  return {
    pkgId: "sample",
    title: "Sample Disc",
    isoName: "sample.iso",
    url: "https://discs.test/sample.iso",
    bytes: bytes.length,
    sha256: await sha256Hex(bytes),
    version,
    volumeName: "Sample Disc",
  };
}

/** `bytes` in three pieces; `between` runs before each. */
function server(bytes: Uint8Array, between: (piece: number) => unknown = () => {}) {
  let asked = 0;
  const fetchImpl = (() => {
    asked++;
    let piece = 0;
    return Promise.resolve(
      new Response(
        new ReadableStream<Uint8Array>(
          {
            async pull(controller) {
              await between(piece);
              if (piece * CHUNK >= bytes.length) {
                controller.close();
                return;
              }
              controller.enqueue(bytes.slice(piece * CHUNK, ++piece * CHUNK));
            },
          },
          { highWaterMark: 0 },
        ),
      ),
    );
  }) as unknown as typeof fetch;
  return { fetchImpl, asked: () => asked };
}

function wizard(controller = new AbortController()) {
  const failures: string[] = [];
  const ui: InstallerUI = {
    begin: () => Promise.resolve({ signal: controller.signal }),
    progress: () => {},
    fail: (message) => {
      failures.push(message);
      return Promise.resolve(null);
    },
    chooseComponents: (options) => Promise.resolve(options.components.map((each) => each.pkgId)),
    finish: () => Promise.resolve(),
  };
  return { ui, failures };
}

const deps = (over: Partial<InstallDeps>): InstallDeps => ({
  stat: files.stat as InstallDeps["stat"],
  mkdirp: async (path) => {
    await files.mkdir(path, { recursive: true } as never).catch(() => {});
  },
  write: () => Promise.reject(new Error("a disc is not written whole")),
  mountIso: (record) => Promise.resolve(`/Discs/${String(record.pkgVersion)}`),
  verify: verifyBlob,
  ui: wizard().ui,
  partFiles: { ...files, openReadSource } as unknown as NonNullable<InstallDeps["partFiles"]>,
  ...over,
});

test("a disc is written as it comes and named once it is right; an update replaces it", async () => {
  const first = disc(1);
  const sizes: number[] = [];
  const { fetchImpl } = server(first, async () => {
    const [part] = await readdir(discsDir()).catch(() => []);
    if (part) sizes.push((await files.stat(`${discsDir()}/${part}`))?.size ?? 0);
  });
  expect(await installCore(await entryOf(first, 1), deps({ fetchImpl }))).toBe("/Discs/1");
  // The first pieces were on the disk before the last had come.
  expect(sizes.at(-1)).toBe(2 * CHUNK);
  expect(await readdir(discsDir())).toEqual(["sample.iso"]);
  expect(await files.stat(discPath("sample.iso"))).toMatchObject({ pkgVersion: 1 });

  // Installed: nothing is asked for.
  const again = server(first);
  await installCore(await entryOf(first, 1), deps({ fetchImpl: again.fetchImpl }));
  expect(again.asked()).toBe(0);

  const second = disc(2);
  expect(
    await installCore(await entryOf(second, 2), deps({ fetchImpl: server(second).fetchImpl })),
  ).toBe("/Discs/2");
  expect((await readFile(discPath("sample.iso")))[0]).toBe(2);
});

test("a wrong, cut off or cancelled download leaves the installed disc and no part of itself", async () => {
  const first = disc(1);
  await installCore(await entryOf(first, 1), deps({ fetchImpl: server(first).fetchImpl }));
  const update = await entryOf(disc(2), 2);
  const cancel = new AbortController();
  const attempts: Array<[Partial<InstallDeps>, string | null]> = [
    [{ fetchImpl: server(disc(3)).fetchImpl }, "Checksum mismatch"],
    [
      {
        fetchImpl: server(disc(2), (piece) => {
          if (piece === 2) throw new Error("The connection was lost");
        }).fetchImpl,
      },
      "The connection was lost",
    ],
    [{ fetchImpl: server(new Uint8Array(4 * CHUNK)).fetchImpl }, "longer than expected"],
    [
      {
        fetchImpl: server(disc(2), (piece) => {
          if (piece === 1) cancel.abort();
        }).fetchImpl,
      },
      null,
    ],
  ];
  for (const [over, why] of attempts) {
    const { ui, failures } = wizard(why === null ? cancel : undefined);
    const error = await installCore(update, deps({ ...over, ui })).catch(
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(Error);
    if (why) expect(failures.join()).toContain(why);
    else expect(failures).toEqual([]);
    expect(await readdir(discsDir())).toEqual(["sample.iso"]);
    expect((await readFile(discPath("sample.iso")))[0]).toBe(1);
  }
});

test("a disc there is no room for is not asked for, and an old download's rest goes", async () => {
  const first = disc(1);
  const { fetchImpl, asked } = server(first);
  free = 1000;
  const { ui, failures } = wizard();
  const entry = await entryOf(first, 1);
  await installCore(entry, deps({ fetchImpl, ui })).catch(() => {});
  expect(failures.join()).toContain("Not enough disk space");
  expect(asked()).toBe(0);

  free = 1e12;
  const left = join(discsDir(), "other.iso.12345678.part");
  const recent = join(discsDir(), "another.iso.12345678.part");
  await writeFile(left, "old");
  await writeFile(recent, "new");
  const longAgo = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
  await utimes(left, longAgo, longAgo);
  await installCore(entry, deps({ fetchImpl: server(first).fetchImpl }));
  // One that may still be written stays.
  expect((await readdir(discsDir())).sort()).toEqual(["another.iso.12345678.part", "sample.iso"]);
});
