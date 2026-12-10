import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { patchSetSha256, skiaPinSchema } from "./build-skia-dependencies.mjs";
import { verifiedNativeBuild } from "./package-compiled-desktop.mjs";

const repository = resolve(fileURLToPath(new URL("../..", import.meta.url)));
/** @param {string | Uint8Array} bytes */
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** A library directory as build-skia-ffi.mjs writes it, whose one input is
 *  the checkout's abi.h recorded with `recorded` as its hash. */
async function builtLibrary(/** @type {string} */ recorded) {
  const directory = await mkdtemp(join(tmpdir(), "yore-native-build-"));
  await writeFile(join(directory, "libyore-skia.dylib"), "library");
  await writeFile(join(directory, "libSDL3.dylib"), "sdl");
  const pin = skiaPinSchema.parse(
    JSON.parse(await readFile(join(repository, "vendor/skia/manifest.json"), "utf8")),
  );
  await writeFile(
    join(directory, "manifest.json"),
    JSON.stringify({
      abi: 1,
      skia: pin.commit,
      patch: patchSetSha256(pin),
      // Recorded where another checkout built it: matched by its sdk/ path.
      inputs: { "/elsewhere/pc/sdk/platform/native/skia/abi.h": recorded },
      library: { path: join(directory, "libyore-skia.dylib"), sha256: sha("library") },
      sdl: { path: join(directory, "libSDL3.dylib"), sha256: sha("sdl") },
    }),
  );
  return directory;
}

test("a native library built from this checkout's sources is accepted", async () => {
  const abi = await readFile(join(repository, "sdk/platform/native/skia/abi.h"));
  const directory = await builtLibrary(sha(abi));
  try {
    const record = await verifiedNativeBuild(join(directory, "libyore-skia.dylib"));
    expect(record.sdl.path).toBe(join(directory, "libSDL3.dylib"));
  } finally {
    await rm(directory, { recursive: true });
  }
});

test("a native library built from other sources is refused, naming the source", async () => {
  const directory = await builtLibrary("0".repeat(64));
  try {
    let message = "";
    await verifiedNativeBuild(join(directory, "libyore-skia.dylib")).catch(
      (/** @type {unknown} */ error) => {
        message = error instanceof Error ? error.message : String(error);
      },
    );
    expect(message).toContain("Stale native source");
    expect(message).toContain("abi.h");
    expect(message).toContain("build-skia-ffi.mjs");
  } finally {
    await rm(directory, { recursive: true });
  }
});
