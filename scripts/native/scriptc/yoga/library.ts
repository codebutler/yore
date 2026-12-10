// The native Yoga library a Bun-compiled app's bundle carries, built by the
// repository's route rather than handed in: `build-app.ts --bun --bundle`
// calls preparedYogaLibrary, which reuses the build of this checkout's
// inputs when the cache has it and verifies, and builds it otherwise.
//
// The cache (~/Library/Caches/Yore Native/yoga, beside the Skia, ANGLE and
// SDL caches) holds:
//   source/yoga-<revision>.tar.gz   the pinned source archive, given once
//   <key>/libyore-yoga.dylib        one build per input set, with its
//   <key>/manifest.json             build record (verify-build.ts)
// The key hashes everything the library is made from: the Yoga revision,
// archive, grid patch, bridge.cpp, compile flags and compiler. A change to
// any of them is a new key, so a stale library is never picked, and
// worktrees of different revisions keep their own builds side by side
// instead of rebuilding over each other. A build is made in a scratch
// directory in the cache and renamed into place, so builds running at once
// never see each other's half-written output. Nothing is fetched: like the
// SDL and Skia routes, the source archive is supplied explicitly (it is
// checked against its pinned sha256 and kept for later builds).
import { createHash } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { copyFile, mkdtemp, readdir, readFile, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildYogaDylib,
  YOGA_COMPILE_FLAGS,
  YOGA_REVISION,
  YOGA_SOURCE_SHA256,
  yogaCompiler,
} from "./build-dylib.mjs";
import { verifiedYogaBuild } from "./verify-build.ts";

const repository = fileURLToPath(new URL("../../../../", import.meta.url));

export const LIBRARY = "libyore-yoga.dylib";

export function defaultYogaCache(home = homedir()): string {
  return join(home, "Library/Caches/Yore Native/yoga");
}

export interface YogaLibraryOptions {
  /** The pinned source archive (`--yoga-source`, `YOGA_SOURCE_ARCHIVE`);
   *  needed only when the cache does not hold it yet. */
  source?: string;
  cache?: string;
  /** The repository whose inputs the library must match (a test's fixture). */
  checkout?: string;
  /** Builds into an empty directory (build-dylib.mjs; a test's fake). */
  build?: (options: { archive: string; output: string }) => Promise<unknown>;
  /** The compiler's identity, part of the key (`clang++ --version`). */
  compiler?: () => string;
  /** Progress lines (stderr by default). */
  log?: (line: string) => void;
  /** The source archive's sha256 (the pinned one; a test's fixture). */
  archiveSha256?: string;
}

async function sha256(path: string): Promise<string> {
  return createHash("sha256")
    .update(await readFile(path))
    .digest("hex");
}

/** The cache key of `checkout`'s inputs. */
export async function yogaLibraryKey(checkout: string, compiler: string): Promise<string> {
  const pin: unknown = JSON.parse(
    await readFile(join(checkout, "vendor/yoga/manifest.json"), "utf8"),
  );
  const inputs = {
    revision: YOGA_REVISION,
    archive: YOGA_SOURCE_SHA256,
    pin,
    bridge: await sha256(join(checkout, "scripts/native/scriptc/yoga/bridge.cpp")),
    flags: YOGA_COMPILE_FLAGS,
    compiler,
  };
  return createHash("sha256").update(JSON.stringify(inputs)).digest("hex").slice(0, 16);
}

/** The cached source archive, taking `given` into the cache first. */
async function sourceArchive(
  cache: string,
  given: string | undefined,
  expected: string,
): Promise<string> {
  const cached = join(cache, "source", `yoga-${YOGA_REVISION}.tar.gz`);
  if (given) {
    const path = resolve(given);
    if ((await sha256(path)) !== expected)
      throw new Error(`${path} is not Yoga ${YOGA_REVISION}'s source archive (sha256 differs)`);
    if (!existsSync(cached)) {
      mkdirSync(join(cache, "source"), { recursive: true });
      const partial = `${cached}.${String(process.pid)}.partial`;
      await copyFile(path, partial);
      await rename(partial, cached);
    }
    return cached;
  }
  if (!existsSync(cached))
    throw new Error(
      [
        `A Bun app's bundle carries native Yoga, built from Yoga's pinned source archive, which is not in ${join(cache, "source")} yet.`,
        "Give it once with --yoga-source <archive> (or YOGA_SOURCE_ARCHIVE); it is kept for later builds:",
        `  curl -fsSL https://codeload.github.com/react/yoga/tar.gz/${YOGA_REVISION} -o yoga-${YOGA_REVISION.slice(0, 7)}.tar.gz`,
        `  (sha256 ${YOGA_SOURCE_SHA256})`,
      ].join("\n"),
    );
  // A cached copy is checked again: the cache is outside the repository.
  if ((await sha256(cached)) !== expected)
    throw new Error(
      `The cached Yoga source archive changed: ${cached} (delete it and give it again)`,
    );
  return cached;
}

/** The path of a libyore-yoga.dylib built from `checkout`'s inputs and
 *  verified against them, building it first when the cache has none (or
 *  holds one that no longer verifies). */
export async function preparedYogaLibrary(options: YogaLibraryOptions = {}): Promise<string> {
  const checkout = options.checkout ?? repository;
  const cache = resolve(options.cache ?? defaultYogaCache());
  const log =
    options.log ??
    ((line: string) => {
      console.error(line);
    });
  const key = await yogaLibraryKey(checkout, (options.compiler ?? yogaCompiler)());
  const directory = join(cache, key);
  const library = join(directory, LIBRARY);
  if (existsSync(directory)) {
    try {
      await verifiedYogaBuild(library, checkout);
      log(`[yoga] native Yoga: ${library}`);
      return library;
    } catch (error) {
      log(
        `[yoga] rebuilding the cached library: ${error instanceof Error ? error.message : String(error)}`,
      );
      await rm(directory, { recursive: true, force: true });
    }
  }
  const archive = await sourceArchive(
    cache,
    options.source ?? process.env.YOGA_SOURCE_ARCHIVE,
    options.archiveSha256 ?? YOGA_SOURCE_SHA256,
  );
  mkdirSync(cache, { recursive: true });
  const scratch = await mkdtemp(join(cache, ".build-"));
  try {
    const output = join(scratch, "out");
    log(`[yoga] building native Yoga (${key})…`);
    await (options.build ?? buildYogaDylib)({ archive, output });
    // A build that does not verify (an input changed under it) is not kept.
    await verifiedYogaBuild(join(output, LIBRARY), checkout);
    // Keep only the library and its record: not the source tree or objects.
    for (const name of await readdir(output))
      if (name !== LIBRARY && name !== "manifest.json")
        await rm(join(output, name), { recursive: true, force: true });
    try {
      await rename(output, directory);
    } catch (error) {
      // Another build of the same key finished first; use its library.
      if (!existsSync(library)) throw error;
    }
    await verifiedYogaBuild(library, checkout);
    log(`[yoga] native Yoga: ${library}`);
    return library;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
