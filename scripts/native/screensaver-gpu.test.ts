import { parseSdlBuildManifest } from "./sdl-build-manifest.ts";
import { required } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { dlopen, FFIType, ptr } from "bun:ffi";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { PNG } from "pngjs";
import { createNativeStorage, startNativeDesktop } from "./desktop.ts";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
if (import.meta.main && process.argv[2] === "child") {
  const profile = required(process.argv[3], "scripts/native/screensaver-gpu.test.ts:12");
  const storage = createNativeStorage(profile);
  storage.local.set("yore.welcome.disabled", "1");
  storage.local.set("yore.saver", JSON.stringify({ timeoutSec: null, enabled: {} }));
  storage.dispose();
  const desktop = await startNativeDesktop({
    library: required(library, "scripts/native/screensaver-gpu.test.ts:18"),
    profile,
    bootUser: "Saver Test",
    rtcLibrary: join(profile, "missing-rtc.dylib"),
  });
  await desktop.ready;
  const sdl = dlopen(
    parseSdlBuildManifest(
      await readFile(
        join(
          dirname(required(library, "scripts/native/screensaver-gpu.test.ts:25")),
          "manifest.json",
        ),
        "utf8",
      ),
    ).sdl.path,
    {
      SDL_PushEvent: { args: [FFIType.ptr], returns: FFIType.bool },
    },
  );
  const { runSaver, isSaverActive, isInputShielded } =
    await import("../../shell/screensaver-runner.ts");
  const { pushHandler } = await import("../../sdk/system/keyboard.ts");
  const { openApp, currentVisualId } = await import("../../sdk/system/apps.ts");
  const { accentId, setAccent } = await import("../../sdk/system/appearance.ts");
  const { setWallpaper } = await import("../../shell/desktop/wallpaper.ts");
  function click(x: number, y: number) {
    for (const kind of [0x401, 0x402]) {
      const event = new Uint8Array(128),
        view = new DataView(event.buffer);
      view.setUint32(0, kind, true);
      view.setUint8(24, 1);
      view.setUint8(25, kind === 0x401 ? 1 : 0);
      view.setFloat32(28, x, true);
      view.setFloat32(32, y, true);
      assert.ok(sdl.symbols.SDL_PushEvent(ptr(event)));
    }
  }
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
  function find(label: string) {
    for (const root of desktop.renderer.host.inputRoots.snapshot().roots) {
      const tree = desktop.renderer.host.renderer.tree(root.rootId);
      let id: number | undefined;
      tree.scene.walk((node) => {
        if (node.state.semantics.label === label) id = node.id;
      });
      if (id !== undefined) return { tree, id };
    }
    throw new Error(`Missing ${label}`);
  }
  async function capture(name: string) {
    const png = desktop.renderer.screenshot();
    if (name === "saver") {
      const { data, width, height } = PNG.sync.read(Buffer.from(png));
      // All four quadrants must be predominantly opaque black, including
      // former window/taskbar/icon areas, with actual stars also painted.
      const black = [0, 0, 0, 0],
        totals = [0, 0, 0, 0];
      let stars = 0;
      for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) {
          const i = (y * width + x) * 4;
          const quadrant = (x < width / 2 ? 0 : 1) + (y < height / 2 ? 0 : 2);
          totals[quadrant]++;
          assert.equal(data[i + 3], 255);
          if (data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 0) black[quadrant]++;
          else stars++;
        }
      for (let q = 0; q < 4; q++)
        assert.ok(
          required(black[q], "scripts/native/screensaver-gpu.test.ts:88") /
            required(totals[q], "scripts/native/screensaver-gpu.test.ts:88") >
            0.95,
        );
      assert.ok(stars > 10);
    }
    if (process.env.YORE_NATIVE_SAVER_SCREENSHOTS)
      await writeFile(join(process.env.YORE_NATIVE_SAVER_SCREENSHOTS, `${name}.png`), png);
  }
  const restoring = process.argv[4] === "restore";
  try {
    if (restoring) {
      assert.equal(currentVisualId(), "sonar");
      const { getObstacleRects: readDesktopObstacles } =
        await import("../../sdk/system/wallpaper/internal/desktop-obstacles.ts");
      const expectedIcons = Number(await readFile(join(profile, "saver-icon-count.txt"), "utf8"));
      // Desktop refresh and presentation settle asynchronously after boot.
      for (let n = 0; n < 100 && readDesktopObstacles(["icon"]).length !== expectedIcons; n++)
        await Bun.sleep(10);
      assert.equal(readDesktopObstacles(["icon"]).length, expectedIcons);
      assert.equal(readDesktopObstacles(["taskbar"]).length, 1);
      await Bun.sleep(650); // Let the existing desktop reveal animation finish.
      await capture("restored-wallpaper");
    } else {
      setAccent("blue");
      await openApp("settings-display");
      await setWallpaper("sonar");
      await Bun.sleep(650);
      assert.equal(currentVisualId(), "sonar");
      await capture("wallpaper");
      const { getObstacleRects: readDesktopObstacles } =
        await import("../../sdk/system/wallpaper/internal/desktop-obstacles.ts");
      const iconCount = readDesktopObstacles(["icon"]).length;
      assert.ok(iconCount > 0);
      await writeFile(join(profile, "saver-icon-count.txt"), String(iconCount));
      const purple = find("Purple"),
        rect = purple.tree.rect(purple.id);
      await runSaver("starfield", { keyboard: pushHandler });
      await Bun.sleep(700);
      assert.equal(isSaverActive(), true);
      assert.equal(currentVisualId(), "starfield");
      await capture("saver");
      click(rect.left + rect.width / 2, rect.top + rect.height / 2);
      for (let n = 0; n < 100 && isSaverActive(); n++) await Bun.sleep(10);
      assert.equal(isSaverActive(), false);
      assert.equal(isInputShielded(), true);
      assert.equal(accentId(), "blue");
      click(rect.left + rect.width / 2, rect.top + rect.height / 2);
      await Bun.sleep(30);
      assert.equal(accentId(), "blue");
      await Bun.sleep(520);
      click(rect.left + rect.width / 2, rect.top + rect.height / 2);
      await Bun.sleep(30);
      assert.equal(accentId(), "purple");
      await capture("restored");
      const focus = purple.tree.focus;
      // A focused swatch can be activated with Space; reset the preference
      // so the keyboard wake guard has an observable effect to protect.
      setAccent("blue");
      await runSaver("starfield", { keyboard: pushHandler });
      key(32, 44); // SDL Space, physical scancode Space.
      for (let n = 0; n < 100 && isSaverActive(); n++) await Bun.sleep(10);
      assert.equal(isSaverActive(), false);
      assert.equal(purple.tree.focus, focus);
      assert.equal(accentId(), "blue");
      await Bun.sleep(520);
      key(32, 44);
      await Bun.sleep(30);
      assert.equal(accentId(), "purple");
      // Teardown an active saver, not just the easier already-dismissed case.
      await runSaver("starfield", { keyboard: pushHandler });
    }
  } finally {
    await desktop.dispose();
    await desktop.closed;
    assert.equal(isSaverActive(), false);
    assert.equal(isInputShielded(), false);
    assert.equal(desktop.renderer.native.resources, 0);
    sdl.close();
  }
  if (!restoring) {
    // Same imported modules, new exact host bindings: no stale backdrop,
    // guard, obstacle provider or selected environment may survive.
    const next = await startNativeDesktop({
      library: required(library, "scripts/native/screensaver-gpu.test.ts:169"),
      profile,
      bootUser: "Saver Test",
      rtcLibrary: join(profile, "missing-rtc.dylib"),
    });
    try {
      await next.ready;
      assert.equal(isSaverActive(), false);
      assert.equal(isInputShielded(), false);
      await setWallpaper("sonar");
      assert.equal(currentVisualId(), "sonar");
    } finally {
      await next.dispose();
      await next.closed;
      assert.equal(next.renderer.native.resources, 0);
    }
  }
  console.log("SAVER_CLOSED");
} else {
  test.skipIf(!library || process.env.YORE_SKIA_GPU_TESTS !== "1")(
    "native saver covers the desktop, shields wake clicks and retires with its session",
    async () => {
      const profile = await mkdtemp(join(tmpdir(), "yore-saver-gpu-"));
      try {
        for (const phase of ["journey", "restore"]) {
          const child = Bun.spawn([process.execPath, import.meta.path, "child", profile, phase], {
            stdout: "pipe",
            stderr: "pipe",
          });
          const [exit, output, error] = await Promise.all([
            child.exited,
            new Response(child.stdout).text(),
            new Response(child.stderr).text(),
          ]);
          expect({ exit, error: exit ? error : "" }).toEqual({
            exit: 0,
            error: "",
          });
          expect(output).toContain("SAVER_CLOSED");
        }
      } finally {
        await rm(profile, { recursive: true });
      }
    },
    60_000,
  );
}
