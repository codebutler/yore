import { requiredProperty } from "../sdk/std/testing/required.ts";
import { required as requiredFixtureValue } from "../sdk/std/testing/required.ts";
// The desktop's window host closing a window a program closed: through the
// window system's animated close, and never leaving a window behind.

import { expect, test } from "bun:test";
import { Box, Window } from "../sdk/gui/toolkit.ts";
import { windowSystem } from "../sdk/gui/internal/window-system.ts";
import { recordingWindowEnvironment } from "../sdk/gui/test-environment.ts";
import { bindDesktopWindowSystem } from "../sdk/system/windows/internal/desktop-window-binding.ts";
import { DesktopWindowSystem } from "../sdk/system/windows/internal/desktop-window-system.ts";
import { createDesktopWindowMounts } from "../sdk/system/windows/internal/browser-window-mounts.ts";
import { environmentRootHost } from "../sdk/system/windows/internal/semantic-window-mounts.ts";
import { windowDeparture } from "../sdk/system/windows/internal/window-departures.ts";
import { desktopHostServices } from "./desktop-host-services.ts";

function desktop() {
  const host = recordingWindowEnvironment(1024, 720);
  const system = new DesktopWindowSystem(host.scheduler, {
    windowsChanged() {},
    windowOpened() {},
    windowClosing() {},
    windowClosed() {},
  });
  const unbind = bindDesktopWindowSystem(system);
  const mounts = createDesktopWindowMounts({
    environment: host.environment,
    windowSystem: system,
    geometry: { load: () => null, save() {} },
    root: environmentRootHost(host.environment),
  });
  return {
    host,
    mounts,
    dispose() {
      mounts.dispose();
      system.dispose();
      unbind();
      host.environment.dispose();
    },
  };
}

test("a window the desktop knows leaves through its close, not at once", async () => {
  const desk = desktop();
  try {
    const win = new Window({ frame: { name: "Probe" } }).child(new Box());
    await desk.mounts.mountExistingWindow(
      win,
      { app: "probe", title: "Probe", width: 300, height: 200 },
      null,
    );
    void requiredProperty(
      requiredFixtureValue(
        desktopHostServices().windows,
        "a window the desktop knows leaves through its close, not at once requires desktopHostServices().windows",
      ),
      "close",
      "a window the desktop knows leaves through its close, not at once requires stable method close",
    ).close(win);
    expect(win.lifecycle).toBe("mounted");
    expect(windowSystem(win).frameState().closed).toBe(true);
    expect(windowDeparture(win)).not.toBeNull();
  } finally {
    desk.dispose();
  }
});

test("a window the close declines still goes", () => {
  const desk = desktop();
  try {
    // Mounted, but not a window the desktop placed: nothing to animate.
    const win = new Window({ frame: { name: "Loose" } }).child(new Box());
    desk.host.environment.mount(win);
    void requiredProperty(
      requiredFixtureValue(
        desktopHostServices().windows,
        "a window the close declines still goes requires desktopHostServices().windows",
      ),
      "close",
      "a window the close declines still goes requires stable method close",
    ).close(win);
    expect(win.lifecycle).toBe("disposed");
  } finally {
    desk.dispose();
  }
});
