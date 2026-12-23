import { expect, test } from "bun:test";
import { environmentRootHost } from "../../windows/internal/semantic-window-mounts.ts";
import { Box, Button, type Widget, type Window } from "../../../gui/toolkit.ts";
import { recordingWindowEnvironment } from "../../../gui/test-environment.ts";
import { memoryWidgetState } from "../../../gui/internal/host-services.ts";
import { installDesktopEnvironment } from "../../environment/internal/ui-environment.ts";
import { bindAppRuntime } from "../../apps.ts";
import type { AppRuntime } from "../../apps/internal/app-runtime.ts";
import { bindWindowMounts } from "../../windows/mount.ts";
import { createDesktopWindowMounts } from "../../windows/internal/browser-window-mounts.ts";
import { bindDesktopWindowSystem } from "../../windows/internal/desktop-window-binding.ts";
import { DesktopWindowSystem } from "../../windows/internal/desktop-window-system.ts";
import { createMountedWindowHost } from "../../windows/internal/mounted-window-host.ts";
import { bringDialogForward, customDialog } from "./open-dialog.ts";

test.each([
  [false, false],
  [true, false],
  [true, true],
])(
  "floating=%s, brought forward=%s: the dialog declares its Enter action and finishes acceptance",
  async (floating, brought) => {
    const host = recordingWindowEnvironment(1024, 720, {
      host: { windows: createMountedWindowHost(), widgetState: memoryWidgetState() },
    });
    const system = new DesktopWindowSystem(host.scheduler, {
      windowsChanged() {},
      windowOpened() {},
      windowClosing() {},
      windowClosed() {},
    });
    const releaseEnvironment = installDesktopEnvironment(host.environment);
    const releaseSystem = bindDesktopWindowSystem(system);
    const releaseApps = bindAppRuntime({
      APPS: {},
      captureProcessScope: () => null,
    } as unknown as AppRuntime);
    const mounts = createDesktopWindowMounts({
      environment: host.environment,
      windowSystem: system,
      geometry: { load: () => null, save() {} },
      root: environmentRootHost(host.environment),
    });
    let mounted!: (win: Window) => void;
    const reachedMount = new Promise<Window>((resolve) => {
      mounted = resolve;
    });
    let continueMount!: () => void;
    const gate = new Promise<void>((resolve) => {
      continueMount = resolve;
    });
    const releaseMounts = bindWindowMounts({
      ...mounts,
      async mountExistingWindow(existingWindow, manifest, scope) {
        const win = await mounts.mountExistingWindow(existingWindow, manifest, scope);
        mounted(win);
        await gate;
        return win;
      },
    });
    try {
      const dialog = customDialog({
        title: "Pending mount",
        modal: !floating,
        cancel: !brought,
        body: new Box().text("Wait for teardown"),
      });
      const win = await reachedMount;
      const defaults = (node: Widget): Button[] => [
        ...(node instanceof Button && node.isDefaultButton() ? [node] : []),
        ...node.childNodes.flatMap(defaults),
      ];
      expect(defaults(win)).toHaveLength(floating ? 0 : 1);
      if (floating) expect(win.pressWindowAction("default")).toBe(false);
      if (brought) {
        bringDialogForward(dialog);
        continueMount();
        await Bun.sleep(20);
        expect(win.pressWindowAction("cancel")).toBe(true);
        expect(await dialog.result()).toBe(true);
        return;
      }
      let answered = false;
      void dialog.result().then(() => {
        answered = true;
      });
      dialog.accept();
      await Promise.resolve();
      await Promise.resolve();
      expect(answered).toBe(false);
      expect(win.lifecycle).toBe("mounted");
      continueMount();
      expect(await dialog.result()).toBe(true);
      if (!floating) {
        expect(win.lifecycle).toBe("disposed");
        expect(host.environment.mountedRoots).toBe(0);
      }
    } finally {
      continueMount();
      releaseMounts();
      mounts.dispose();
      system.dispose();
      releaseSystem();
      releaseApps();
      releaseEnvironment();
      host.environment.dispose();
    }
  },
);
