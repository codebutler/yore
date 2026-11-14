import { windowSystem } from "../../sdk/gui/internal/window-system.ts";
import { parseSdlBuildManifest } from "./sdl-build-manifest.ts";
import { required } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { dlopen, FFIType, ptr } from "bun:ffi";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { createNativeStorage, nativeControlBounds, startNativeDesktop } from "./desktop.ts";

// The ANGLE-enabled library (built with --angle-cache) whose manifest names
// the verified ANGLE cache.
const library = process.env.YORE_SKIA_FFI_LIBRARY;
const enabled =
  !!library &&
  process.env.YORE_SKIA_GPU_TESTS === "1" &&
  process.env.YORE_NATIVE_WEBGL_TESTS === "1";

if (import.meta.main && process.argv[2] === "child") {
  const profile = required(process.argv[3], "scripts/native/teapot-gpu.test.ts:18");
  const storage = createNativeStorage(profile);
  storage.local.set("yore.welcome.disabled", "1");
  storage.local.set("yore.saver.disabled", "1");
  storage.dispose();
  const desktop = await startNativeDesktop({
    library: required(library, "scripts/native/teapot-gpu.test.ts:23"),
    profile,
    bootUser: "Teapot Test",
  });
  await desktop.ready;
  const sdl = dlopen(
    parseSdlBuildManifest(
      await readFile(
        join(dirname(required(library, "scripts/native/teapot-gpu.test.ts:28")), "manifest.json"),
        "utf8",
      ),
    ).sdl.path,
    { SDL_PushEvent: { args: [FFIType.ptr], returns: FFIType.bool } },
  );
  const mouse = (type: number, x: number, y: number, held: boolean) => {
    const event = new Uint8Array(128),
      view = new DataView(event.buffer);
    view.setUint32(0, type, true);
    if (type === 0x400) view.setUint32(24, held ? 1 : 0, true);
    else {
      view.setUint8(24, 1);
      view.setUint8(25, type === 0x401 ? 1 : 0);
    }
    view.setFloat32(28, x, true);
    view.setFloat32(32, y, true);
    assert.ok(sdl.symbols.SDL_PushEvent(ptr(event)));
  };
  const { mountToolkitWindow } = await import("../../sdk/system/windows/toolkit-app.ts");
  const { MeshView } = await import("../../sdk/gui/mesh.ts");
  const { parseProject, projectResource } = await import("../../sdk/wren/runtime/project-model.ts");
  const project = parseProject(
    await readFile(
      new URL("../../test-fixtures/wrench/legacy-samples/teapot.wrench", import.meta.url),
      "utf8",
    ),
  );
  const model = required(
    projectResource(project, "teapot.obj"),
    "scripts/native/teapot-gpu.test.ts:53",
  );
  // Teapot now lives in Wrench. Exercise its shared TS control on the native
  // surface here; samples.test.ts runs the project's actual Wren handler.
  const openTeapot = () =>
    mountToolkitWindow(
      { app: "wrench", title: "Teapot", width: 480, height: 400, minWidth: 200, minHeight: 160 },
      (win) => {
        win
          .flexCol()
          .fill()
          .p(0)
          .child(
            new MeshView()
              .fill()
              .obj(model)
              .material(0.85, 0.42, 0.28)
              .camera(11.5)
              .orientation(0, 0.35)
              .spin(0.6),
          );
      },
    );
  const { minimizeWindow, restoreWindow } = await import("../../sdk/system/windows.ts");
  const trees = () =>
    desktop.renderer.host.inputRoots
      .snapshot()
      .roots.map((root) => desktop.renderer.host.renderer.tree(root.rootId));
  const workerCanvas = () => {
    for (const tree of trees())
      for (const [id, worker] of tree.workerCanvases) return { tree, id, worker };
    return null;
  };
  /** Distinct frames presented over `ms`. */
  const frames = async (ms: number) => {
    const seen = new Set<unknown>();
    const end = performance.now() + ms;
    while (performance.now() < end) {
      const image = workerCanvas()?.worker.image;
      if (image) seen.add(image);
      await Bun.sleep(5);
    }
    return seen.size;
  };
  async function capture(name: string) {
    if (process.env.YORE_NATIVE_TEAPOT_SCREENSHOTS)
      await writeFile(
        join(process.env.YORE_NATIVE_TEAPOT_SCREENSHOTS, `${name}.png`),
        desktop.renderer.screenshot(),
      );
  }
  try {
    const { win } = await openTeapot();
    assert.ok(win);
    for (let i = 0; i < 300 && !workerCanvas()?.worker.image; i++) await Bun.sleep(10);
    assert.ok(workerCanvas()?.worker.image, "Teapot presented no frame");
    // Display-paced: the pot animates on frame callbacks once the window's
    // opening effect (which shows a snapshot) has finished.
    await Bun.sleep(700);
    const running = await frames(500);
    assert.ok(running >= 10, `only ${String(running)} frames in 500 ms`);
    await capture("running");

    // Orbit through the real input path.
    const canvas = required(workerCanvas(), "scripts/native/teapot-gpu.test.ts:116");
    const box = canvas.tree.rect(canvas.id);
    const x = box.left + box.width / 2,
      y = box.top + box.height / 2;
    mouse(0x400, x, y, false);
    mouse(0x401, x, y, true);
    for (let step = 1; step <= 6; step++) {
      mouse(0x400, x + step * 12, y + step * 4, true);
      await Bun.sleep(16);
    }
    mouse(0x402, x + 72, y + 24, false);
    await Bun.sleep(100);

    // Resize: the drawing buffer follows the canvas.
    const before = required(
      required(workerCanvas(), "scripts/native/teapot-gpu.test.ts:130").worker.image,
      "scripts/native/teapot-gpu.test.ts:130",
    );
    const initial = { width: before.width(), height: before.height() };
    win.move(60, 40, 640, 500);
    let size = initial;
    for (let i = 0; i < 200; i++) {
      const image = workerCanvas()?.worker.image;
      size = image ? { width: image.width(), height: image.height() } : size;
      if (size.width > initial.width) break;
      await Bun.sleep(10);
    }
    const box2 = required(workerCanvas(), "scripts/native/teapot-gpu.test.ts:140").tree.rect(
      required(workerCanvas(), "scripts/native/teapot-gpu.test.ts:140").id,
    );
    const scale = desktop.renderer.window.poll().geometry.geometry.scale;
    assert.equal(
      size.width,
      Math.round(box2.width * scale),
      JSON.stringify({ initial, size, box2 }),
    );
    assert.equal(
      size.height,
      Math.round(box2.height * scale),
      JSON.stringify({ initial, size, box2 }),
    );
    assert.ok(size.width > initial.width && size.height > initial.height);
    await capture("resized");

    // Minimized and unpreviewed: the worker parks (no frame callbacks).
    {
      minimizeWindow(win);
      await Promise.resolve();
    }
    await Bun.sleep(700);
    const parked = await frames(400);
    assert.ok(parked <= 1, `${String(parked)} frames while minimized`);
    // A live taskbar preview presents it again.
    const button = nativeControlBounds(
      desktop.renderer.host,
      `yore-task-button-${String(windowSystem(win).frameId())}`,
    );
    assert.ok(button);
    mouse(0x400, button.left + button.width / 2, button.top + button.height / 2, false);
    for (let i = 0; i < 100 && !trees().some((tree) => tree.windowMirrors.size); i++)
      await Bun.sleep(10);
    const previewed = await frames(500);
    assert.ok(previewed >= 5, `only ${String(previewed)} frames while previewed`);
    await capture("preview");
    mouse(0x400, 500, 300, false);
    {
      restoreWindow(win);
      await Promise.resolve();
    }
    await Bun.sleep(700);
    assert.ok((await frames(300)) >= 5);

    // Quit: the worker, its context and the surface are all released.
    await desktop.owner.windows.close(win);
    // The desktop composes pixel and WebGL providers; observe the actual
    // native WebGL registry ABI, as the session-shutdown check below does.
    const closedRegistry = dlopen(required(library, "Teapot native library missing"), {
      yw_live: { args: [], returns: FFIType.u32 },
    });
    try {
      for (let i = 0; i < 200 && closedRegistry.symbols.yw_live() !== 0; i++) await Bun.sleep(10);
      assert.equal(closedRegistry.symbols.yw_live(), 0);
    } finally {
      closedRegistry.close();
    }
    console.log(JSON.stringify({ running, parked, previewed, size, initial }));

    // Ending the session with Teapot still drawing (logout) releases it too.
    await openTeapot();
    for (let i = 0; i < 300 && !workerCanvas()?.worker.image; i++) await Bun.sleep(10);
    assert.ok(workerCanvas()?.worker.image, "reopened Teapot presented no frame");
  } finally {
    await desktop.dispose();
    await desktop.closed;
    assert.equal(desktop.renderer.native.resources, 0);
    sdl.close();
  }
  const registry = dlopen(required(library, "scripts/native/teapot-gpu.test.ts:190"), {
    yw_live: { args: [], returns: FFIType.u32 },
  });
  for (let i = 0; i < 200 && registry.symbols.yw_live() !== 0; i++) await Bun.sleep(10);
  assert.equal(registry.symbols.yw_live(), 0, "native WebGL objects outlived the session");
  registry.close();
  console.log("TEAPOT_CLOSED");
} else {
  test.skipIf(!enabled)(
    "native Teapot draws through the shared worker canvas, parks while hidden and cleans up",
    async () => {
      const profile = await mkdtemp(join(tmpdir(), "yore-teapot-gpu-"));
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
        expect(output).toContain("TEAPOT_CLOSED");
      } finally {
        await rm(profile, { recursive: true });
      }
    },
    90_000,
  );
}
