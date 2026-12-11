// preparedYogaLibrary over a fixture checkout and a fake build: it reuses a
// build of the checkout's inputs, builds when there is none or the cached one
// no longer verifies, takes the source archive once, and keeps nothing that
// fails verification. The real compile is build-dylib.mjs's (bun-engine.test.ts
// loads its output when YORE_YOGA_LIBRARY is set).
import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { YOGA_COMPILE_FLAGS, YOGA_REVISION, YOGA_SOURCE_SHA256 } from "./build-dylib.mjs";
import { LIBRARY, preparedYogaLibrary } from "./library.ts";

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "yoga-library-"));
  roots.push(root);
  const checkout = join(root, "checkout");
  mkdirSync(join(checkout, "vendor/yoga"), { recursive: true });
  mkdirSync(join(checkout, "scripts/native/scriptc/yoga"), { recursive: true });
  writeFileSync(
    join(checkout, "vendor/yoga/manifest.json"),
    JSON.stringify({ revision: YOGA_REVISION, sha256: { "current-grid.patch": "patch" } }),
  );
  const bridge = join(checkout, "scripts/native/scriptc/yoga/bridge.cpp");
  writeFileSync(bridge, "bridge v1");
  const archive = join(root, "yoga.tar.gz");
  writeFileSync(archive, "source archive");
  const cache = join(root, "cache");
  const lines: string[] = [];
  const builds: string[] = [];
  let builtBridge = () => sha("bridge v1");
  let compiler = "clang 1";
  const options = (extra: object = {}) => ({
    checkout,
    cache,
    archiveSha256: sha("source archive"),
    compiler: () => compiler,
    log: (line: string) => void lines.push(line),
    build: ({ archive: from, output }: { archive: string; output: string }) => {
      builds.push(from);
      mkdirSync(output, { recursive: true });
      writeFileSync(join(output, LIBRARY), `library ${String(builds.length)}`);
      writeFileSync(join(output, "unit-0.o"), "object");
      writeFileSync(
        join(output, "manifest.json"),
        JSON.stringify({
          revision: YOGA_REVISION,
          archiveSha256: YOGA_SOURCE_SHA256,
          patchSha256: "patch",
          bridgeSha256: builtBridge(),
          compiler,
          flags: [...YOGA_COMPILE_FLAGS],
          library: { path: LIBRARY, sha256: sha(`library ${String(builds.length)}`) },
        }),
      );
      return Promise.resolve();
    },
    ...extra,
  });
  return {
    root,
    checkout,
    bridge,
    archive,
    cache,
    lines,
    builds,
    options,
    setCompiler: (next: string) => {
      compiler = next;
    },
    setBuiltBridge: (next: () => string) => {
      builtBridge = next;
    },
  };
}

async function failure(run: Promise<unknown>): Promise<string> {
  try {
    await run;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error("expected a failure");
}

test("with no source archive anywhere, the build is refused, naming how to give it", async () => {
  const f = fixture();
  const message = await failure(preparedYogaLibrary(f.options()));
  expect(message).toContain("--yoga-source");
  expect(message).toContain(YOGA_REVISION);
  expect(f.builds).toEqual([]);
});

test("an archive that is not the pinned source is refused", async () => {
  const f = fixture();
  writeFileSync(f.archive, "another archive");
  expect(await failure(preparedYogaLibrary(f.options({ source: f.archive })))).toContain(
    "sha256 differs",
  );
  expect(f.builds).toEqual([]);
});

test("the first build takes the archive into the cache; later ones reuse the library", async () => {
  const f = fixture();
  const first = await preparedYogaLibrary(f.options({ source: f.archive }));
  expect(f.builds).toHaveLength(1);
  // Only the library and its record are kept, under the inputs' key.
  expect(readdirSync(join(first, "..")).sort()).toEqual([LIBRARY, "manifest.json"]);
  expect(existsSync(join(f.cache, "source", `yoga-${YOGA_REVISION}.tar.gz`))).toBe(true);
  // No scratch directory is left behind.
  expect(readdirSync(f.cache).filter((name) => name.startsWith(".build-"))).toEqual([]);
  // The archive is no longer needed, and nothing is rebuilt.
  rmSync(f.archive);
  expect(await preparedYogaLibrary(f.options())).toBe(first);
  expect(f.builds).toHaveLength(1);
});

test("changed inputs build a library of their own; a tampered one is rebuilt", async () => {
  const f = fixture();
  const first = await preparedYogaLibrary(f.options({ source: f.archive }));
  // The bridge changed: a new key, built; the old build stays for its revision.
  writeFileSync(f.bridge, "bridge v2");
  f.setBuiltBridge(() => sha("bridge v2"));
  const second = await preparedYogaLibrary(f.options());
  expect(second).not.toBe(first);
  expect(f.builds).toHaveLength(2);
  expect(existsSync(first)).toBe(true);
  // A new compiler is a new key too.
  f.setCompiler("clang 2");
  const third = await preparedYogaLibrary(f.options());
  expect(third).not.toBe(second);
  expect(f.builds).toHaveLength(3);
  // A cached library changed since its build: said, and rebuilt in place.
  writeFileSync(third, "tampered");
  expect(await preparedYogaLibrary(f.options())).toBe(third);
  expect(f.builds).toHaveLength(4);
  expect(f.lines.some((line) => line.includes("rebuilding the cached library"))).toBe(true);
});

test("a build that does not verify is refused and nothing of it is kept", async () => {
  const f = fixture();
  f.setBuiltBridge(() => sha("some other bridge"));
  expect(await failure(preparedYogaLibrary(f.options({ source: f.archive })))).toContain(
    "Stale Yoga bridge",
  );
  expect(readdirSync(f.cache)).toEqual(["source"]);
});
