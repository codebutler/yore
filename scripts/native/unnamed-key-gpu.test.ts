import { parseSdlBuildManifest } from "./sdl-build-manifest.ts";
import { required } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { dlopen, FFIType, ptr } from "bun:ffi";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { createNativeStorage, startNativeDesktop } from "./desktop.ts";

// A key the shortcut vocabulary has no name for (a JIS keyboard's Eisu key)
// used to throw out of the event pump, which shut the whole native desktop
// down. It is now dropped, and the keys after it still arrive.
const library = process.env.YORE_SKIA_FFI_LIBRARY;
const SDL_SCANCODE_LANG2 = 145; // Eisu on a JIS keyboard
const SDLK_LANG2 = 0x4000_0000 | SDL_SCANCODE_LANG2;

if (import.meta.main && process.argv[2] === "child") {
  const profile = required(process.argv[3], "scripts/native/unnamed-key-gpu.test.ts:17");
  const storage = createNativeStorage(profile);
  storage.local.set("yore.welcome.disabled", "1");
  storage.local.set("yore.saver", JSON.stringify({ timeoutSec: null, enabled: {} }));
  storage.dispose();
  const desktop = await startNativeDesktop({
    library: required(library, "scripts/native/unnamed-key-gpu.test.ts:23"),
    profile,
    bootUser: "Key Test",
    rtcLibrary: join(profile, "missing-rtc.dylib"),
  });
  await desktop.ready;
  const sdl = dlopen(
    parseSdlBuildManifest(
      await readFile(
        join(
          dirname(required(library, "scripts/native/unnamed-key-gpu.test.ts:30")),
          "manifest.json",
        ),
        "utf8",
      ),
    ).sdl.path,
    { SDL_PushEvent: { args: [FFIType.ptr], returns: FFIType.bool } },
  );
  const { pushHandler } = await import("../../sdk/system/keyboard.ts");
  function key(code: number, scancode: number) {
    for (const kind of [0x300, 0x301]) {
      const event = new Uint8Array(128),
        view = new DataView(event.buffer);
      view.setUint32(0, kind, true);
      view.setUint32(24, scancode, true);
      view.setUint32(28, code, true);
      view.setUint8(36, kind === 0x300 ? 1 : 0);
      assert.ok(sdl.symbols.SDL_PushEvent(ptr(event)));
    }
  }
  const seen: string[] = [];
  const release = pushHandler("unnamed-key-test", (event) => {
    seen.push(event.code);
    return false;
  });
  try {
    key(SDLK_LANG2, SDL_SCANCODE_LANG2);
    key(97, 4); // "a" on KeyA, after the unnamed key
    for (let n = 0; n < 100 && !seen.includes("KeyA"); n++) await Bun.sleep(10);
    assert.equal(desktop.active, true);
    assert.deepEqual(seen, ["KeyA"]);
  } finally {
    release();
    await desktop.dispose();
    await desktop.closed;
    sdl.close();
  }
  console.log("UNNAMED_KEY_SURVIVED");
} else {
  test.skipIf(!library || process.env.YORE_SKIA_GPU_TESTS !== "1")(
    "a key with no name in the vocabulary is dropped instead of closing the desktop",
    async () => {
      const profile = await mkdtemp(join(tmpdir(), "yore-unnamed-key-gpu-"));
      try {
        const child = Bun.spawn([process.execPath, import.meta.path, "child", profile], {
          stdout: "pipe",
          stderr: "pipe",
        });
        const [exit, output, error] = await Promise.all([
          child.exited,
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
        ]);
        expect({ exit, error: exit ? error : "" }).toEqual({ exit: 0, error: "" });
        expect(output).toContain("UNNAMED_KEY_SURVIVED");
      } finally {
        await rm(profile, { recursive: true });
      }
    },
    60_000,
  );
}
