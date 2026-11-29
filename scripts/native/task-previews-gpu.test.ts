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

const library = process.env.YORE_SKIA_FFI_LIBRARY;
if (import.meta.main && process.argv[2] === "child") {
  const profile = required(process.argv[3], "scripts/native/task-previews-gpu.test.ts:11");
  const storage = createNativeStorage(profile);
  storage.local.set("yore.welcome.disabled", "1");
  storage.local.set("yore.saver.disabled", "1");
  storage.local.set("yore.yorenet.autoConnect", "0");
  storage.dispose();
  const desktop = await startNativeDesktop({
    library: required(library, "scripts/native/task-previews-gpu.test.ts:18"),
    profile,
    bootUser: "Preview Test",
  });
  await desktop.ready;
  const sdl = dlopen(
    parseSdlBuildManifest(
      await readFile(
        join(
          dirname(required(library, "scripts/native/task-previews-gpu.test.ts:24")),
          "manifest.json",
        ),
        "utf8",
      ),
    ).sdl.path,
    {
      SDL_PushEvent: { args: [FFIType.ptr], returns: FFIType.bool },
    },
  );
  function move(x: number, y: number, held = false) {
    const event = new Uint8Array(128),
      view = new DataView(event.buffer);
    view.setUint32(0, 0x400, true);
    view.setUint32(24, held ? 1 : 0, true);
    view.setFloat32(28, x, true);
    view.setFloat32(32, y, true);
    assert.ok(sdl.symbols.SDL_PushEvent(ptr(event)));
  }
  function button(x: number, y: number, down: boolean) {
    const event = new Uint8Array(128),
      view = new DataView(event.buffer);
    view.setUint32(0, down ? 0x401 : 0x402, true);
    view.setUint8(24, 1);
    view.setUint8(25, down ? 1 : 0);
    view.setFloat32(28, x, true);
    view.setFloat32(32, y, true);
    assert.ok(sdl.symbols.SDL_PushEvent(ptr(event)));
  }
  const { openApp, appWindows } = await import("../../sdk/system/apps.ts");
  const { minimizeWindow, restoreWindow } = await import("../../sdk/system/windows.ts");
  const { getEdge, applyEdge } = await import("../../shell/taskbar/edge.ts");
  const { workingArea } = await import("../../sdk/system/windows/internal/index.ts");
  const { moveWindowToDesktop, currentDesktop } = await import("../../sdk/system/desktops.ts");
  const trees = () =>
    desktop.renderer.host.inputRoots
      .snapshot()
      .roots.map((root) => desktop.renderer.host.renderer.tree(root.rootId));
  const mirrors = () => trees().filter((tree) => tree.windowMirrors.size);
  async function capture(name: string) {
    if (process.env.YORE_NATIVE_PREVIEW_SCREENSHOTS)
      await writeFile(
        join(process.env.YORE_NATIVE_PREVIEW_SCREENSHOTS, `${name}.png`),
        desktop.renderer.screenshot(),
      );
  }
  try {
    await openApp("calc");
    for (let i = 0; i < 200 && !appWindows("calc").length; i++) await Bun.sleep(25);
    const win = required(appWindows("calc")[0], "scripts/native/task-previews-gpu.test.ts:68");
    assert.ok(win);
    await Bun.sleep(650);
    const hover = async () => {
      const btn = nativeControlBounds(
        desktop.renderer.host,
        `yore-task-button-${String(windowSystem(win).frameId())}`,
      );
      assert.ok(btn);
      move(btn.left + btn.width / 2, btn.top + btn.height / 2);
      for (let i = 0; i < 100 && !mirrors().length; i++) await Bun.sleep(10);
      assert.equal(mirrors().length, 1);
      await Bun.sleep(150);
      const preview = required(mirrors()[0], "scripts/native/task-previews-gpu.test.ts:78");
      const rect = preview.rect(preview.scene.rootId);
      assert.ok(
        rect.left >= 0 && rect.top >= 0 && rect.right <= 1024 && rect.bottom <= 720,
        JSON.stringify(rect),
      );
    };
    for (const edge of ["bottom", "top", "left", "right"] as const) {
      move(500, 350);
      await Bun.sleep(100);
      if (process.env.YORE_NATIVE_POINTER_CAPTURE_TESTS === "1" && getEdge() !== edge) {
        const bar = required(
          nativeControlBounds(desktop.renderer.host, "yore-taskbar"),
          "scripts/native/task-previews-gpu.test.ts:89",
        );
        const x = bar.left + bar.width / 2,
          y = bar.top + bar.height / 2;
        move(x, y);
        button(x, y, true);
        await Bun.sleep(20);
        const toX = edge === "left" ? 2 : edge === "right" ? 1022 : 500;
        const toY = edge === "top" ? 2 : edge === "bottom" ? 718 : 350;
        move(toX, toY, true);
        await Bun.sleep(20);
        button(toX, toY, false);
      } else applyEdge(edge);
      await Bun.sleep(150);
      assert.equal(getEdge(), edge);
      assert.equal(mirrors().length, 0);
      await hover();
      const area = workingArea();
      assert.ok(
        edge === "left"
          ? area.left > 0
          : edge === "right"
            ? area.right < 1024
            : edge === "top"
              ? area.top > 0
              : area.bottom < 720,
      );
      await capture(edge);
    }
    move(500, 350);
    await Bun.sleep(100);
    {
      minimizeWindow(win);
      await Promise.resolve();
    }
    await Bun.sleep(650);
    await hover();
    await capture("minimized");
    assert.equal(win.frameState().minimized, true);
    moveWindowToDesktop(win, 1);
    await Bun.sleep(100);
    assert.equal(mirrors().length, 0);
    let pager: { left: number; top: number; width: number; height: number } | undefined;
    for (const tree of trees())
      tree.scene.walk((node) => {
        if (node.state.semantics.label === "Desktop 2") pager = tree.rect(node.id);
      });
    assert.ok(pager);
    button(pager.left + pager.width / 2, pager.top + pager.height / 2, true);
    button(pager.left + pager.width / 2, pager.top + pager.height / 2, false);
    for (let i = 0; i < 200 && currentDesktop() !== 1; i++) await Bun.sleep(10);
    assert.equal(currentDesktop(), 1);
    await Bun.sleep(650);
    await hover();
    move(500, 350);
    await Bun.sleep(100);
    {
      restoreWindow(win);
      await Promise.resolve();
    }
    await Bun.sleep(650);
    await hover();
    await capture("workspace");
  } finally {
    await desktop.dispose();
    await desktop.closed;
    assert.equal(desktop.renderer.native.resources, 0);
    sdl.close();
  }
  console.log("PREVIEWS_CLOSED");
} else {
  test.skipIf(!library || process.env.YORE_SKIA_GPU_TESTS !== "1")(
    "native live task previews follow docking, minimization and workspace ownership",
    async () => {
      const profile = await mkdtemp(join(tmpdir(), "yore-preview-gpu-"));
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
        expect(output).toContain("PREVIEWS_CLOSED");
      } finally {
        await rm(profile, { recursive: true });
      }
    },
    60_000,
  );
}
