import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { appendFile, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import anglePin from "../../vendor/angle/manifest.json" with { type: "json" };
import { patchSetSha256, skiaPinSchema } from "./build-skia-dependencies.mjs";
import {
  verifiedNativeBuild,
  verifyPackagedNative,
  writePackagedNativeRecords,
} from "./package-compiled-desktop.mjs";
import {
  CODESIGN_BIN,
  executeReleasePipeline,
  resolveReleaseSigningConfig,
} from "./release-signing.mjs";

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

// The packaged runtime checks its native libraries against hashes the
// packager records (ANGLE's verified-manifest.json, the WebRTC library's
// provenance.json, manifest.json). Signing rewrites a library's bytes, so the
// records must be written after the nested code is signed and before the
// bundle is sealed. #2797 wrote them before signing, and the packaged desktop
// stopped with "Changed ANGLE artifact: libEGL.dylib" and YoreNet off.
describe("packaged native records", () => {
  const ANGLE = "Contents/Resources/native/angle/angle/out/YoreMetal";
  const NATIVE = "Contents/Resources/native";
  const libraries = [
    `${NATIVE}/libyore-skia.dylib`,
    `${NATIVE}/libSDL3.0.dylib`,
    `${NATIVE}/libyore-rtc.dylib`,
    `${ANGLE}/libEGL.dylib`,
    `${ANGLE}/libGLESv2.dylib`,
  ];
  const rtcInputs = [
    "vendor/libdatachannel/manifest.json",
    ...[
      "Cargo.toml",
      "Cargo.lock",
      "src/lib.rs",
      "src/rtc.rs",
      "src/rtc_shown.cmake",
      "src/rtc_shown.cpp",
    ].map((name) => `sdk/platform/native/yore-native/${name}`),
  ];

  /** A 64-bit little-endian Mach-O dylib header, enough for signing discovery. */
  const fakeDylib = (/** @type {string} */ name) => {
    const header = Buffer.alloc(32);
    header.writeUInt32LE(0xfeedfacf, 0);
    header.writeUInt32LE(6, 12);
    return Buffer.concat([header, Buffer.from(name)]);
  };

  /** A staged bundle as the packager leaves it before signing, and the
   *  records it would write: provenance that matches this checkout. */
  async function stagedBundle() {
    const root = await mkdtemp(join(tmpdir(), "yore-package-records-"));
    const app = join(root, "Yore.app");
    await mkdir(join(app, "Contents/MacOS"), { recursive: true });
    await writeFile(
      join(app, "Contents/Info.plist"),
      "<plist><dict><key>CFBundleExecutable</key><string>Yore</string></dict></plist>\n",
    );
    await writeFile(join(app, "Contents/MacOS/Yore"), "executable");
    for (const path of libraries) {
      await mkdir(dirname(join(app, path)), { recursive: true });
      await writeFile(join(app, path), fakeDylib(path));
    }
    for (const path of rtcInputs) {
      const target = join(app, "Contents/Resources/runtime", path);
      await mkdir(dirname(target), { recursive: true });
      await copyFile(join(repository, path), target);
    }
    const shim = createHash("sha256");
    for (const path of rtcInputs.slice(1)) shim.update(await readFile(join(repository, path)));
    const skia = skiaPinSchema.parse(
      JSON.parse(await readFile(join(repository, "vendor/skia/manifest.json"), "utf8")),
    );
    const records = {
      abi: 1,
      skia: skia.commit,
      patch: patchSetSha256(skia),
      sdl: "libSDL3.0.dylib",
      rtcProvenance: {
        library: "libyore-rtc.dylib",
        manifestSha256: sha(await readFile(join(repository, rtcInputs[0] ?? ""))),
        shimSha256: shim.digest("hex"),
      },
      angle: {
        schema: 1,
        sourceCommit: anglePin.commit,
        pinSha256: sha(JSON.stringify(anglePin)),
        argsSha256: anglePin.argsSha256,
      },
    };
    return { root, app, contents: join(app, "Contents"), frameworks: join(app, NATIVE), records };
  }

  /** Signs as codesign does for this test: a signed file's bytes change. */
  const signingRunner = async (/** @type {string[]} */ command) => {
    const target = command.at(-1) ?? "";
    if (command[0] === CODESIGN_BIN && command[1] === "--force" && target.endsWith(".dylib"))
      await appendFile(target, "\nsigned");
    return { exitCode: 0, stdout: "", stderr: "" };
  };

  /** @param {string} contents */
  const failure = (contents) =>
    verifyPackagedNative(contents).then(
      () => "",
      (/** @type {unknown} */ error) => (error instanceof Error ? error.message : String(error)),
    );

  test("records written before the seal describe the signed libraries", async () => {
    const { root, app, contents, frameworks, records } = await stagedBundle();
    try {
      await executeReleasePipeline({
        bundlePath: app,
        config: resolveReleaseSigningConfig({}, { bundlePath: app, env: {} }),
        runner: signingRunner,
        beforeSeal: () => writePackagedNativeRecords(frameworks, records),
      });
      expect(await failure(contents)).toBe("");
      // The check is not weakened: a library changed after packaging is refused.
      await appendFile(join(app, `${ANGLE}/libEGL.dylib`), "!");
      expect(await failure(contents)).toBe("Changed ANGLE artifact: libEGL.dylib");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("a changed WebRTC library is reported stale", async () => {
    const { root, app, contents, frameworks, records } = await stagedBundle();
    try {
      await executeReleasePipeline({
        bundlePath: app,
        config: resolveReleaseSigningConfig({}, { bundlePath: app, env: {} }),
        runner: signingRunner,
        beforeSeal: () => writePackagedNativeRecords(frameworks, records),
      });
      await appendFile(join(app, `${NATIVE}/libyore-rtc.dylib`), "!");
      expect(await failure(contents)).toContain("the library changed after it was built");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("records written before signing are refused, as the packaged desktop refused them", async () => {
    const { root, app, contents, frameworks, records } = await stagedBundle();
    try {
      await writePackagedNativeRecords(frameworks, records);
      await executeReleasePipeline({
        bundlePath: app,
        config: resolveReleaseSigningConfig({}, { bundlePath: app, env: {} }),
        runner: signingRunner,
      });
      expect(await failure(contents)).toBe("Changed ANGLE artifact: libEGL.dylib");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
