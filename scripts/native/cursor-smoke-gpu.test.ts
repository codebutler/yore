import { parseSdlBuildManifest } from "./sdl-build-manifest.ts";
import { required } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
const gpu = process.env.YORE_SKIA_GPU_TESTS === "1";

if (import.meta.main && process.argv[2] === "child") {
  const { dlopen, FFIType } = await import("bun:ffi");
  const { startNativeDesktop, createNativeStorage } = await import("./desktop.ts");
  const profile = required(process.argv[3], "scripts/native/cursor-smoke-gpu.test.ts:12");
  const dark = process.argv[4] === "dark";
  const storage = createNativeStorage(profile);
  storage.local.set("yore.welcome.disabled", "1");
  storage.local.set("yore.saver.disabled", "1");
  storage.dispose();
  const desktop = await startNativeDesktop({
    library: required(library, "scripts/native/cursor-smoke-gpu.test.ts:19"),
    profile,
    bootUser: "Cursor Test",
    osPreferences: { dark, reducedMotion: false },
  });
  try {
    await desktop.ready;
    const manifest = parseSdlBuildManifest(
      await readFile(
        join(
          dirname(required(library, "scripts/native/cursor-smoke-gpu.test.ts:26")),
          "manifest.json",
        ),
        "utf8",
      ),
    );
    const sdl = dlopen(manifest.sdl.path, {
      SDL_GetCursor: { args: [], returns: FFIType.ptr },
      SDL_GetDefaultCursor: { args: [], returns: FFIType.ptr },
    });
    try {
      if (!sdl.symbols.SDL_GetCursor()) throw new Error("No native cursor is active");
      if (sdl.symbols.SDL_GetCursor() === sdl.symbols.SDL_GetDefaultCursor())
        throw new Error("Native desktop retained the system default cursor");
    } finally {
      sdl.close();
    }
    console.log(`CURSOR_READY_${dark ? "DARK" : "LIGHT"}`);
  } finally {
    await desktop.dispose();
    await desktop.closed;
  }
  if (desktop.renderer.native.resources !== 0) throw new Error("Native resources leaked");
} else {
  test.skipIf(!library || !gpu)(
    "native desktop creates Yore image cursors in light and dark themes",
    async () => {
      for (const scheme of ["light", "dark"] as const) {
        const profile = await mkdtemp(join(tmpdir(), "yore-cursor-gpu-"));
        try {
          const child = Bun.spawn([process.execPath, import.meta.path, "child", profile, scheme], {
            stdout: "pipe",
            stderr: "pipe",
          });
          const [exit, output, error] = await Promise.all([
            child.exited,
            new Response(child.stdout).text(),
            new Response(child.stderr).text(),
          ]);
          expect({ exit, error: exit ? error : "" }).toEqual({ exit: 0, error: "" });
          expect(output).toContain(`CURSOR_READY_${scheme.toUpperCase()}`);
        } finally {
          await rm(profile, { recursive: true });
        }
      }
    },
    30_000,
  );
}
