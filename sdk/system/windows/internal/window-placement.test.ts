// Where a window built in code first goes: its own remembered place, or the
// place it was given, settled before the window reveals.

import { expect, test } from "bun:test";
import { Box, Window } from "../../../gui/toolkit.ts";
import { windowSystem as frameSystem } from "../../../gui/internal/widgets/window.ts";
import { recordingWindowEnvironment } from "../../../gui/test-environment.ts";
import { bindDesktopWindowSystem } from "./desktop-window-binding.ts";
import { DesktopWindowSystem } from "./desktop-window-system.ts";
import { createDesktopWindowMounts } from "./browser-window-mounts.ts";
import { environmentRootHost } from "./semantic-window-mounts.ts";

type Geometry = { left: number; top: number; width: number; height: number };

function desktop(saved: Record<string, Geometry>) {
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
    geometry: { load: (key) => saved[key] ?? null, save() {} },
    root: environmentRootHost(host.environment),
  });
  return {
    mounts,
    dispose() {
      mounts.dispose();
      system.dispose();
      unbind();
      host.environment.dispose();
    },
  };
}

const place = (win: Window) => {
  const { left, top } = frameSystem(win).authoredGeometry();
  return { left, top };
};

test("a built window comes back to the place remembered under its own key", async () => {
  const desk = desktop({ "prefs:form": { left: 310, top: 170, width: 300, height: 200 } });
  try {
    const built = new Window({ frame: { name: "Prefs" } }).child(new Box());
    built.setGeometryPersistenceKey("prefs:form");
    await desk.mounts.mountExistingWindow(
      built,
      { app: "probe", title: "Prefs", width: 300, height: 200, center: true },
      null,
    );
    expect(place(built)).toEqual({ left: 310, top: 170 });
  } finally {
    desk.dispose();
  }
});

test("a place given before showing beats the remembered one", async () => {
  const desk = desktop({ "prefs:form": { left: 310, top: 170, width: 300, height: 200 } });
  try {
    const built = new Window({ frame: { name: "Prefs" } }).child(new Box());
    built.setGeometryPersistenceKey("prefs:form");
    await desk.mounts.mountExistingWindow(
      built,
      { app: "probe", title: "Prefs", width: 300, height: 200, position: { left: 40, top: 60 } },
      null,
    );
    expect(place(built)).toEqual({ left: 40, top: 60 });
  } finally {
    desk.dispose();
  }
});
