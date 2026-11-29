import { required } from "../../sdk/std/testing/required.ts";
// Arkanoid runs on a pass-through wallpaper canvas. An SDL click on the bare
// desktop must reach Screen.onPointer as overChrome=false; the ball can then
// hit a real app window and ask for permission to collapse/nudge it. This is
// OS-queued input on Skia/Metal, not a physical HID acceptance test.
import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { startPageJourney } from "./page-journey.ts";

const library = process.env.YORE_SKIA_FFI_LIBRARY;

if (import.meta.main && process.argv[2] === "child") {
  const j = await startPageJourney(
    required(library, "scripts/native/arkanoid-obstacle-gpu.test.ts:15"),
    "arkanoid-obstacle",
    {
      profile: required(process.argv[3], "scripts/native/arkanoid-obstacle-gpu.test.ts:16"),
      disableNetworkAutoConnect: true,
    },
  );
  try {
    const { appWindows, openApp, currentVisualId } = await import("../../sdk/system/apps.ts");
    const { windowSystem } = await import("../../sdk/gui/internal/window-system.ts");
    const { skiaDesktopBackgroundAt } =
      await import("../../sdk/platform/renderer/skia-desktop-queries.ts");
    await openApp("calc");
    await j.until("Calculator window", () => appWindows("calc").length > 0);
    const calc = required(appWindows("calc")[0], "scripts/native/arkanoid-obstacle-gpu.test.ts:26");
    calc.setGeometry({ left: 370, top: 400, width: 300, height: 130 });
    await openApp("arkanoid");
    await j.until("Arkanoid wallpaper canvas", () => {
      if (currentVisualId() !== "arkanoid") return false;
      for (const root of j.desktop.renderer.host.inputRoots.snapshot().roots) {
        const tree = j.desktop.renderer.host.renderer.tree(root.rootId);
        let mounted = false;
        tree.scene.walk((node) => {
          if (node.state.content.canvasSurface?.profile !== "worker") return;
          const rect = tree.visualRect(node.id);
          if (rect.width > 0 && rect.height > 0) mounted = true;
        });
        const isMounted = (): boolean => mounted;
        if (isMounted()) return true;
      }
      return false;
    });
    assert.ok(
      j.desktop.renderer.screenshot().byteLength > 0,
      "Arkanoid's first frame did not draw",
    );
    const before = calc.rect();
    assert.equal(skiaDesktopBackgroundAt(j.desktop.renderer.host, 512, 200), true);
    const click = (x: number, y: number) => {
      j.mouse(0x400, x, y);
      j.mouse(0x401, x, y);
      j.mouse(0x402, x, y);
    };
    click(512, 200); // centres the paddle below Calculator
    await j.until("script permission for Calc", () => !!j.find((c) => c.text === "Once"), 20_000);
    const once = required(
      j.find((c) => c.text === "Once"),
      "scripts/native/arkanoid-obstacle-gpu.test.ts:56",
    );
    let id = once.id;
    let rect = once.rect;
    for (let i = 0; i < 5 && (rect.width < 40 || rect.height < 16); i++) {
      const parent = once.tree.scene.get(id).parent;
      if (parent === null) break;
      id = parent;
      rect = once.tree.rect(id);
    }
    assert.ok(rect.width >= 40 && rect.height >= 16, "Once must be clickable");
    click(rect.left + rect.width / 2, rect.top + rect.height / 2);
    await j.until(
      "Arkanoid collapses Calc",
      () => windowSystem(calc).frameState().collapsed,
      10_000,
    );
    await j.until(
      "Arkanoid nudges Calc",
      () => calc.rect().left !== before.left || calc.rect().top !== before.top,
      2_000,
    );
    const after = calc.rect();
    assert.ok(after.left !== before.left || after.top !== before.top);
    assert.equal(windowSystem(calc).frameState().collapsed, true);
    if (process.env.YORE_ARKANOID_SCREENSHOT)
      await Bun.write(process.env.YORE_ARKANOID_SCREENSHOT, j.desktop.renderer.screenshot());
    console.log("ARKANOID_OBSTACLE_OK");
  } finally {
    await j.dispose();
  }
} else {
  test.skipIf(!library || process.env.YORE_SKIA_GPU_TESTS !== "1")(
    "native Arkanoid launches from a pass-through wallpaper and punches a window obstacle",
    async () => {
      const profile = await mkdtemp(join(tmpdir(), "yore-arkanoid-obstacle-"));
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
        expect(output).toContain("ARKANOID_OBSTACLE_OK");
      } finally {
        await rm(profile, { recursive: true });
      }
    },
    45_000,
  );
}
