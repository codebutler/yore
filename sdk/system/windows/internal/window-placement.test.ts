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
import {
  fitWindowToWorkArea,
  initializeWindowSize,
  placeWindow,
  type WindowPlacementHost,
} from "./window-placement.ts";
import { windowAnimationState } from "./window-state.ts";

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
      const listeners: ((width: number, height: number) => void)[] = [];
      const resize = () => {
        for (const listener of listeners) listener(300, 200);
      };
      const placement: WindowPlacementHost = {
        mobile: false,
        current: () => true,
        size: () => ({ width: 300, height: 200 }),
        // Its size arrives on the first resize, which the test then sends.
        observeSize: (listener) => {
          listeners.push(listener);
          return () => {};
        },
        microtask: () => {},
        screen: () => ({ left: 0, top: 0, width: 1024, height: 720 }),
        nextPosition: () => ({ left: 120, top: 80 }),
        geometryKey: () => null,
        appWindowPlaces: () => taken,
        isSnapped: () => false,
        onGeometrySettled: () => () => {},
        geometry: { load: () => null, save() {} },
        workArea: () => ({ left: 0, top: 0, width: 1024, height: 690 }),
        maximize: () => {},
        onGestureStart: () => () => {},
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
      screen: () => ({ left: 0, top: 0, width: 402, height: 874 }),
      nextPosition: () => ({ left: 0, top: 0 }),
      geometryKey: () => null,
      appWindowPlaces: () => [],
      isSnapped: () => false,
      onGeometrySettled: () => () => {},
      geometry: { load: () => null, save() {} },
      workArea: () => ({ left: 0, top: 62, width: 402, height: 778 }),
      maximize: () => {},
      onGestureStart: () => () => {},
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

// An iPad's 834-point-wide work area (a 1210-point screen, less the taskbar).
const IPAD = { left: 0, top: 0, width: 834, height: 1170 };
const LIMITS = { minWidth: 220, minHeight: 60, resizable: true, maximizable: true };

test("a window that fits the work area is left exactly where it is", () => {
  expect(fitWindowToWorkArea({ width: 834, height: 500 }, IPAD, LIMITS)).toEqual({ kind: "fits" });
  expect(fitWindowToWorkArea({ width: 600, height: 420 }, IPAD, LIMITS)).toEqual({ kind: "fits" });
});

test("a window wider than the work area takes its width and starts at its edge", () => {
  // Filer is 860 wide, Atlas 1040 (minimum 720 x 540): both shrink to fit.
  expect(fitWindowToWorkArea({ width: 860, height: 500 }, IPAD, LIMITS)).toEqual({
    kind: "resize",
    geometry: { left: 0, width: 834 },
  });
  expect(
    fitWindowToWorkArea({ width: 1040, height: 660 }, IPAD, {
      ...LIMITS,
      minWidth: 720,
      minHeight: 540,
    }),
  ).toEqual({ kind: "resize", geometry: { left: 0, width: 834 } });
  // Both axes, with the area below a top strut.
  expect(
    fitWindowToWorkArea(
      { width: 1000, height: 900 },
      { left: 0, top: 62, width: 402, height: 778 },
      LIMITS,
    ),
  ).toEqual({ kind: "resize", geometry: { left: 0, width: 402, top: 62, height: 778 } });
});

test("a window that fits but hangs past an edge slides back inside", () => {
  // Terminal (720 x 440) cascaded to x 240 on the iPad: 960 > 834.
  expect(
    fitWindowToWorkArea({ left: 240, top: 210, width: 720, height: 440 }, IPAD, LIMITS),
  ).toEqual({ kind: "move", geometry: { left: 114 } });
  // Past the bottom, and above a top strut.
  expect(
    fitWindowToWorkArea(
      { left: 10, top: 900, width: 600, height: 420 },
      { left: 0, top: 32, width: 834, height: 1130 },
      LIMITS,
    ),
  ).toEqual({ kind: "move", geometry: { top: 742 } });
  expect(
    fitWindowToWorkArea(
      { left: 10, top: 0, width: 600, height: 420 },
      { left: 0, top: 32, width: 834, height: 1130 },
      LIMITS,
    ),
  ).toEqual({ kind: "move", geometry: { top: 32 } });
  // Inside the area: untouched (a desktop's cascade at 1440 x 872).
  expect(
    fitWindowToWorkArea(
      { left: 150, top: 110, width: 1040, height: 660 },
      { left: 0, top: 0, width: 1440, height: 872 },
      LIMITS,
    ),
  ).toEqual({ kind: "fits" });
  // A window shrunk on one axis is slid inside on the other.
  expect(
    fitWindowToWorkArea({ left: 120, top: 900, width: 860, height: 500 }, IPAD, LIMITS),
  ).toEqual({ kind: "resize", geometry: { left: 0, width: 834, top: 670 } });
});

test("a window whose minimum does not fit maximizes, or moves when it cannot", () => {
  const big = { ...LIMITS, minWidth: 900 };
  expect(fitWindowToWorkArea({ width: 1000, height: 600 }, IPAD, big)).toEqual({
    kind: "maximize",
  });
  // A fixed-size window that cannot maximize keeps its size at the area's edge.
  expect(
    fitWindowToWorkArea({ width: 1000, height: 600 }, IPAD, {
      ...LIMITS,
      resizable: false,
      maximizable: false,
    }),
  ).toEqual({ kind: "move", geometry: { left: 0 } });
});

/** Runs `body` with a window opened at 860 x 500 on an iPad. */
function withWideWindow(
  body: (rig: {
    win: Window;
    resize: (width: number, height: number) => void;
    gesture: () => void;
    covers: (on: boolean) => void;
  }) => void,
  { oneSize = false } = {},
) {
  const host = recordingWindowEnvironment(834, 1210);
  try {
    const win = new Window({
      frame: { name: "Filer", noResize: oneSize, noMaximize: oneSize },
    }).child(new Box());
    host.environment.mount(win);
    let resize = (_width: number, _height: number) => {};
    let gesture = () => {};
    let covering = false;
    const placement: WindowPlacementHost = {
      mobile: false,
      current: () => true,
      size: () => ({ width: 0, height: 0 }),
      observeSize: (listener) => {
        resize = listener;
        return () => {
          resize = () => {};
        };
      },
      microtask: () => {},
      screen: () => ({ left: 0, top: 0, width: 834, height: 1210 }),
      nextPosition: () => ({ left: 120, top: 80 }),
      geometryKey: () => null,
      appWindowPlaces: () => [],
      isSnapped: () => covering,
      onGeometrySettled: () => () => {},
      geometry: { load: () => null, save() {} },
      workArea: () => IPAD,
      maximize: () => {},
      onGestureStart: (listener) => {
        gesture = listener;
        return () => {};
      },
    };
    placeWindow(
      win,
      { ...REQUEST, width: 860, height: 500, noResize: oneSize },
      placement,
    );
    body({
      win,
      resize: (width, height) => {
        resize(width, height);
      },
      gesture: () => {
        gesture();
      },
      covers: (on) => {
        covering = on;
      },
    });
    win.dispose();
  } finally {
    host.environment.dispose();
  }
}

test("an opening window too wide for the work area is fitted once its size arrives", () => {
  withWideWindow(({ win, resize, gesture }) => {
    resize(860, 500);
    expect(frameSystem(win).authoredGeometry()).toMatchObject({ left: 0, top: 80, width: 834 });
    // Once the user moves or resizes it, it is theirs: nothing refits it.
    gesture();
    win.setGeometry({ left: 40, width: 900 });
    resize(900, 500);
    expect(frameSystem(win).authoredGeometry()).toMatchObject({ left: 40, width: 900 });
  });
});

test("a window too large to fit stays where its program puts it after it opened", () => {
  withWideWindow(
    ({ win, resize }) => {
      resize(860, 1300);
      expect(frameSystem(win).authoredGeometry()).toMatchObject({ left: 0, top: 0 });
      win.setGeometry({ left: -20, top: 20 });
      resize(870, 1300);
      expect(frameSystem(win).authoredGeometry()).toMatchObject({ left: -20, top: 20 });
    },
    { oneSize: true },
  );
});

const RESTORED = { left: 120, top: 80, width: 600, height: 400 };

test("a window back from the whole screen is not fitted to it", () => {
  withWideWindow(({ win, resize, covers }) => {
    resize(860, 500);
    covers(true);
    resize(834, 1210);
    // Its last size there is reported once more, with nothing to say so.
    covers(false);
    win.setGeometry(RESTORED);
    resize(834, 1210);
    expect(frameSystem(win).authoredGeometry()).toMatchObject(RESTORED);
  });
});

test("the sizes a window passes through on its way are not its opening size", () => {
  withWideWindow(({ win, resize }) => {
    windowAnimationState(win).morphing = true;
    win.setGeometry(RESTORED);
    resize(836, 1172);
    expect(frameSystem(win).authoredGeometry()).toMatchObject(RESTORED);
    windowAnimationState(win).morphing = false;
  });
});

const REQUEST: NormalWindowPresentationRequest = {
  app: "probe",
  title: "Note",
  width: 300,
  height: 200,
  contentWidth: null,
  contentHeight: null,
  noResize: false,
  minWidth: null,
  minHeight: null,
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

/** Opens a window on a 1440 x 900 desktop (work area 1440 x 872) the way a
 *  composition does, then lets its size arrive. */
function openOnDesktop(
  request: NormalWindowPresentationRequest,
  options: {
    seed?: { left: number; top: number };
    saved?: Geometry;
    size: { width: number; height: number };
  },
) {
  const host = recordingWindowEnvironment(1440, 900);
  const win = new Window({ frame: { name: "Probe" } }).child(new Box());
  host.environment.mount(win);
  const listeners: ((width: number, height: number) => void)[] = [];
  const placement: WindowPlacementHost = {
    mobile: false,
    current: () => true,
    size: () => ({ width: 0, height: 0 }),
    observeSize: (listener) => {
      listeners.push(listener);
      return () => {
        listeners.splice(listeners.indexOf(listener), 1);
      };
    },
    microtask: () => {},
    screen: () => ({ left: 0, top: 0, width: 1440, height: 900 }),
    nextPosition: () => options.seed ?? { left: 120, top: 80 },
    geometryKey: () => (options.saved ? "probe" : null),
    appWindowPlaces: () => [],
    isSnapped: () => false,
    onGeometrySettled: () => () => {},
    geometry: { load: () => options.saved ?? null, save() {} },
    workArea: () => ({ left: 0, top: 0, width: 1440, height: 872 }),
    maximize: () => {},
    onGestureStart: () => () => {},
  };
  if (options.saved) win.setGeometry(options.saved);
  placeWindow(win, request, placement);
  win.setGeometry(options.size);
  for (const listener of listeners.slice()) listener(options.size.width, options.size.height);
  const geometry = frameSystem(win).authoredGeometry();
  win.dispose();
  host.environment.dispose();
  return geometry;
}

test("a desktop cascade deep enough to reach the taskbar slides back above it", () => {
  // The eighth cascade step (330, 290) with Atlas's 660 height ends at 950,
  // under the taskbar at 872: the window system chose that place, so the
  // window is slid up onto the screen. (Before #2887 it hung under the
  // taskbar.) The shallow steps are untouched.
  expect(
    openOnDesktop(REQUEST, { seed: { left: 330, top: 290 }, size: { width: 1040, height: 660 } }),
  ).toMatchObject({ left: 330, top: 212, width: 1040, height: 660 });
  expect(
    openOnDesktop(REQUEST, { seed: { left: 150, top: 110 }, size: { width: 1040, height: 660 } }),
  ).toMatchObject({ left: 150, top: 110, width: 1040, height: 660 });
});

test("a place the user left or the program gave is not slid, even part off the screen", () => {
  // Remembered from last time, hanging off the right edge.
  expect(
    openOnDesktop(REQUEST, {
      saved: { left: 1200, top: 300, width: 600, height: 400 },
      size: { width: 600, height: 400 },
    }),
  ).toMatchObject({ left: 1200, top: 300 });
  // Given by the program before showing.
  expect(
    openOnDesktop(
      { ...REQUEST, position: { left: 1300, top: 700 } },
      { size: { width: 600, height: 400 } },
    ),
  ).toMatchObject({ left: 1300, top: 700 });
});

test("a dialog on a phone takes the size it asks for, as far as the work area goes", () => {
  const host = recordingWindowEnvironment(390, 844);
  try {
    const win = new Window({ frame: { name: "Find a Time" } }).child(new Box());
    host.environment.mount(win);
    const sizes: [number, number][] = [];
    win.setBodySize = (width: number, height: number) => {
      sizes.push([width, height]);
      return win;
    };
    const placement: WindowPlacementHost = {
      mobile: true,
      current: () => true,
      // It has no size until this gives it one: nothing waits for a resize.
      size: () => ({ width: 0, height: 0 }),
      observeSize: () => () => {},
      microtask: () => {},
      viewport: () => ({ width: 390, height: 844 }),
      nextPosition: () => ({ left: 0, top: 0 }),
      geometryKey: () => null,
      appWindowPlaces: () => [],
      isSnapped: () => false,
      onGeometrySettled: () => () => {},
      geometry: { load: () => null, save() {} },
      workArea: () => ({ left: 0, top: 44, width: 390, height: 800 }),
      maximize: () => {},
      onGestureStart: () => () => {},
    };
    const sized = { ...REQUEST, width: null, height: null, contentWidth: 640, contentHeight: 340 };
    initializeWindowSize(win, { ...sized, modal: true }, placement);
    expect(sizes).toEqual([[390, 340]]);
    // Any other window is maximized on a phone: its size is not applied.
    sizes.length = 0;
    initializeWindowSize(win, sized, placement);
    expect(sizes).toEqual([]);
  } finally {
    host.environment.dispose();
  }
});
