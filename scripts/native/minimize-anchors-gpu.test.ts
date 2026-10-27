// Native desktop obstacles and minimize targets come from what the window
// system, taskbar and tray publish (#1502, D5). Minimize anchors: a window minimizes to its task button, and a
// tray-resident window (mounted with a `trayId`, no task button) to its tray
// icon. Before, Skia refused a `trayId` window outright, and both renderers
// found the task button by an id string.
import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { createNativeStorage, nativeControlBounds, startNativeDesktop } from "./desktop.ts";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
if (import.meta.main && process.argv[2] === "child") {
  const profile = process.argv[3]!;
  const screenshot = process.argv[4];
  const storage = createNativeStorage(profile);
  storage.local.set("yore.welcome.disabled", "1");
  storage.dispose();
  const desktop = await startNativeDesktop({ library: library!, profile, bootUser: "Anchors" });
  const settle = async (frames = 10) => {
    for (let i = 0; i < frames; i++) await Bun.sleep(20);
  };
  try {
    await desktop.ready;
    const { openApp, appWindows } = await import("../../sdk/system/apps.ts");
    const { minimizeWindow, restoreWindow } = await import("../../sdk/system/windows.ts");
    const { mountWindow } = await import("../../sdk/system/windows/mount.ts");
    const { add: addTrayIcon, remove: removeTrayIcon } = await import("../../sdk/system/tray.ts");
    const { Box } = await import("../../sdk/gui/toolkit.ts");
    const { effectsAvailable } = await import("../../sdk/system/appearance.ts");
    const fx = await import("../../sdk/platform/renderer/window-effects.ts");
    await openApp("calc");
    await settle(25);
    // Skia draws the effects once it has painted.
    assert.equal(effectsAvailable(), true);

    // Desktop obstacles are the same published widgets on every renderer.
    const { getObstacleRects, punchObstacle } =
      await import("../../sdk/system/wallpaper/internal/desktop-obstacles.ts");
    for (let i = 0; i < 200 && !appWindows("calc").length; i++) await Bun.sleep(25);
    const calcWindow = appWindows("calc")[0]!;
    assert.ok(calcWindow, "Calc window did not open");
    assert.equal(getObstacleRects(["taskbar"]).length, 1);
    assert.ok(getObstacleRects(["icon"]).length > 0);
    for (let i = 0; i < 200 && !getObstacleRects(["window"]).length; i++) await Bun.sleep(25);
    const obstacle = getObstacleRects(["window"]).find((r) => r.frame === calcWindow.frameId());
    assert.ok(obstacle);
    const before = calcWindow.rect();
    punchObstacle(obstacle.id, 20, 10);
    await settle(10);
    assert.equal(calcWindow.rect().left, before.left + 20);
    punchObstacle(obstacle.id, -20, -10); // and back down again
    await settle(10);

    const targets: Array<{ left: number; top: number; width: number; height: number }> = [];
    const host = fx.windowEffects();
    const stop = fx.registerWindowEffects({
      ...host,
      flip: (ids, target, direction, done) => {
        targets.push(target);
        host.flip(ids, target, direction, done);
      },
      genieMinimize: (lead, target, members, done) => {
        targets.push(target);
        return host.genieMinimize(lead, target, members, done);
      },
      genieRestore: (lead, target, members, done) => {
        targets.push(target);
        return host.genieRestore(lead, target, members, done);
      },
    });
    const near = (
      actual: { left: number; top: number; width: number; height: number },
      expected: { left: number; top: number; width: number; height: number } | null,
    ) => {
      assert.ok(expected);
      for (const key of ["left", "top", "width", "height"] as const)
        assert.ok(
          Math.abs(actual[key] - expected[key]) < 1,
          `${key}: ${actual[key]} vs ${expected[key]}`,
        );
    };
    try {
      const calc = appWindows("calc")[0]!;
      minimizeWindow(calc);
      if (screenshot) {
        await settle(6);
        await writeFile(screenshot, desktop.renderer.screenshot());
      }
      await settle(40);
      assert.equal(calc.isMinimized(), true);
      near(
        targets[0]!,
        nativeControlBounds(desktop.renderer.host, `yore-task-button-${calc.frameId()}`),
      );
      restoreWindow(calc);
      await settle(40);
      assert.equal(calc.isMinimized(), false);
      near(targets[1]!, targets[0]!);

      addTrayIcon({ id: "anchor-test", icon: "px-clock", label: "Anchor test" });
      const resident = await mountWindow({
        app: "calc",
        title: "Tray resident",
        trayId: "anchor-test",
        noTaskButton: true,
        width: 220,
        height: 140,
        body: new Box(),
      });
      await settle(25);
      minimizeWindow(resident);
      await settle(40);
      assert.equal(resident.isMinimized(), true);
      near(targets[2]!, nativeControlBounds(desktop.renderer.host, "anchor-test"));
      removeTrayIcon("anchor-test");
    } finally {
      stop();
    }
  } finally {
    await desktop.dispose();
    await desktop.closed.catch(() => {});
  }
  console.log("ANCHORS_OK");
  // The relay belongs to the process, not this disposed desktop journey.
  process.exit(0);
} else {
  test.skipIf(!library || process.env.YORE_SKIA_GPU_TESTS !== "1")(
    "native windows minimize to their task button, and tray-resident ones to their tray icon",
    async () => {
      const profile = await mkdtemp(join(tmpdir(), "yore-anchors-"));
      try {
        const child = Bun.spawn(
          [
            process.execPath,
            import.meta.path,
            "child",
            profile,
            process.env.YORE_ANCHORS_SCREENSHOT ?? "",
          ],
          {
            stdout: "pipe",
            stderr: "pipe",
          },
        );
        const [exit, output, error] = await Promise.all([
          child.exited,
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
        ]);
        expect({ exit, error: exit ? error : "" }).toEqual({ exit: 0, error: "" });
        expect(output).toContain("ANCHORS_OK");
      } finally {
        await rm(profile, { recursive: true });
      }
    },
    60_000,
  );
}
