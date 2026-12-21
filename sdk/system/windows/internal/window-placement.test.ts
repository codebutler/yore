// Where a window built in code first goes: its own remembered place, or the
// place it was given, settled before the window reveals.

import { expect, test } from "bun:test";
import { Box, Window } from "../../../gui/toolkit.ts";
import { windowSystem as frameSystem } from "../../../gui/internal/widgets/window.ts";
import { recordingWindowEnvironment } from "../../../gui/test-environment.ts";
import { bindDesktopWindowSystem } from "./desktop-window-binding.ts";
import { DesktopWindowSystem } from "./desktop-window-system.ts";
import { createDesktopWindowMounts } from "./browser-window-mounts.ts";
import {
  environmentRootHost,
  type NormalWindowPresentationRequest,
} from "./semantic-window-mounts.ts";
import { placeWindow, type WindowPlacementHost } from "./window-placement.ts";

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

test("a centred window that would open exactly on another of its app's steps off it", () => {
  const host = recordingWindowEnvironment(1024, 720);
  let dialog: NormalWindowPresentationRequest["dialog"] = undefined;
  try {
    const place = (taken: { left: number; top: number }[]) => {
      const win = new Window({ frame: { name: "Note" } }).child(new Box());
      host.environment.mount(win);
      let resize = () => {};
      const placement: WindowPlacementHost = {
        mobile: false,
        current: () => true,
        size: () => ({ width: 300, height: 200 }),
        // Its size arrives on the first resize, which the test then sends.
        observeSize: (listener) => {
          resize = () => {
            listener(300, 200);
          };
          return () => {};
        },
        microtask: () => {},
        viewport: () => ({ width: 1024, height: 720 }),
        nextPosition: () => ({ left: 120, top: 80 }),
        geometryKey: () => null,
        appWindowPlaces: () => taken,
        isSnapped: () => false,
        onGeometrySettled: () => () => {},
        geometry: { load: () => null, save() {} },
      };
      placeWindow(win, { ...REQUEST, center: true, dialog }, placement);
      resize();
      const { left, top } = frameSystem(win).authoredGeometry();
      win.dispose();
      return { left, top };
    };
    const alone = place([]);
    expect(alone).toEqual({ left: 360, top: 260 });
    // A copy where the first one sits steps 30 down and right, past both.
    expect(place([alone])).toEqual({ left: 390, top: 290 });
    expect(place([alone, { left: 390, top: 290 }])).toEqual({ left: 420, top: 320 });
    // A Dialog service dialog stays centred.
    dialog = "floating";
    expect(place([alone])).toEqual({ left: 360, top: 260 });
  } finally {
    host.environment.dispose();
  }
});

test("a centred window maximized before its size arrives stays where maximizing put it", () => {
  const host = recordingWindowEnvironment(402, 874);
  try {
    const win = new Window({ frame: { name: "Calc" } }).child(new Box());
    host.environment.mount(win);
    let resize = () => {};
    const placement: WindowPlacementHost = {
      mobile: true,
      current: () => true,
      size: () => ({ width: 402, height: 778 }),
      observeSize: (listener) => {
        resize = () => {
          listener(402, 778);
        };
        return () => {};
      },
      microtask: () => {},
      viewport: () => ({ width: 402, height: 874 }),
      nextPosition: () => ({ left: 0, top: 0 }),
      geometryKey: () => null,
      appWindowPlaces: () => [],
      isSnapped: () => false,
      onGeometrySettled: () => () => {},
      geometry: { load: () => null, save() {} },
    };
    placeWindow(win, { ...REQUEST, center: true }, placement);
    // The phone shell maximizes it under the status bar, then its size lands.
    frameSystem(win).applyFrameState({ maximized: true });
    win.setGeometry({ left: 0, top: 62, width: 402, height: 778 });
    resize();
    const { left, top } = frameSystem(win).authoredGeometry();
    win.dispose();
    expect({ left, top }).toEqual({ left: 0, top: 62 });
  } finally {
    host.environment.dispose();
  }
});

const REQUEST: NormalWindowPresentationRequest = {
  app: "probe",
  title: "Note",
  width: 300,
  height: 200,
  contentWidth: null,
  contentHeight: null,
  noResize: false,
  exactInitialSize: false,
  aspectBody: false,
  center: false,
  defaultRightInset: undefined,
  geometryKey: null,
  position: null,
  modal: false,
  sheet: null,
  dialog: undefined,
};
