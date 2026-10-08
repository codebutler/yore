import { expect, test } from "bun:test";
import { environmentRootHost } from "../../windows/internal/semantic-window-mounts.ts";
import { Box, type Window } from "../../../gui/toolkit.ts";
import { recordingWindowEnvironment } from "../../../gui/test-environment.ts";
import { installDesktopEnvironment } from "../../environment/internal/ui-environment.ts";
import { bindAppRuntime } from "../../apps.ts";
import type { AppRuntime } from "../../apps/internal/app-runtime.ts";
import { bindWindowMounts } from "../../windows/mount.ts";
import { createDesktopWindowMounts } from "../../windows/internal/browser-window-mounts.ts";
import { bindDesktopWindowSystem } from "../../windows/internal/desktop-window-binding.ts";
import { DesktopWindowSystem } from "../../windows/internal/desktop-window-system.ts";
import { customDialog } from "./open-dialog.ts";

test("a dialog accepted during mount awaits the exact mount and teardown before returning its answer", async () => {
  const host = recordingWindowEnvironment(1024, 720);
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
    async mountWindow(...args) {
      const win = await mounts.mountWindow(...args);
      mounted(win);
      await gate;
      return win;
    },
  });
  try {
    const dialog = customDialog({
      title: "Pending mount",
      body: new Box().text("Wait for teardown"),
    });
    const win = await reachedMount;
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
    expect(win.lifecycle).toBe("disposed");
    expect(host.environment.mountedRoots).toBe(0);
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
});
