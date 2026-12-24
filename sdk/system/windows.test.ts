import { required as requireFixture } from "../std/testing/required.ts";
import { fixturePromise } from "../std/testing/promise.ts";
import { registerWindowSystemAdapter } from "../gui/internal/window-system-adapters.ts";
import { windowSystemDouble } from "../gui/internal/testing/window-system-double.ts";
import { registerWindowEffects, windowEffects } from "../platform/renderer/window-effects.ts";
import { windowAnimationState } from "./windows/internal/window-state.ts";
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { ManualUiScheduler } from "../platform/ui-scheduler.ts";
import {
  bindDesktopWindowSystem,
  createDesktopWindowSystem,
} from "./windows/internal/desktop-window-binding.ts";
import { on } from "./bus.ts";
import {
  closeWindow,
  hideWindowGroup,
  destroyWindowGroup,
  minimizeWindow,
  showWindowGroup,
  showSingleWindow,
  TOPIC_BEFORE_CLOSE,
  TOPIC_WINDOW_CLOSED,
} from "./windows.ts";
import type { Widget, Window } from "../gui/toolkit.ts";
import { publishWindowAnchor } from "./windows/internal/minimize-anchors.ts";
import type { WindowFrameProjectionState } from "../platform/renderer/window-frame-contract.ts";
import type { WindowClosedSettlement } from "./windows/internal/window-close-events.ts";
import { recordingEnvironment } from "../gui/test-environment.ts";
import { installDesktopEnvironment } from "./environment/internal/ui-environment.ts";
import {
  clearWindowPolicyState,
  setWindowCloseAction,
  setWindowClosePrompt,
} from "./windows/internal/window-policy-state.ts";
import type { DesktopWindowRegistration } from "./windows/internal/desktop-window-system.ts";
import { WINDOW_Z } from "./windows/internal/window-system-constants.ts";
import { Z_LAYERS } from "../platform/z-bands.ts";

// Window policy is DOM-free: these doubles stand in for the semantic Window
// only. No renderer frame is involved, as on the native desktop.

let host: ReturnType<typeof recordingEnvironment>;
let uninstallEnvironment = () => {};
const scheduler = new ManualUiScheduler();
const windowSystem = createDesktopWindowSystem(scheduler);
let unbindWindowSystem = () => {};
const live = new Set<Window>();
const adapterReleases: Array<() => void> = [];

beforeAll(() => {
  unbindWindowSystem = bindDesktopWindowSystem(windowSystem);
  host = recordingEnvironment();
  uninstallEnvironment = installDesktopEnvironment(host.environment);
});

afterEach(() => {
  for (const win of live) win.dispose();
  live.clear();
  for (const release of adapterReleases.splice(0).reverse()) release();
});

afterAll(() => {
  windowSystem.dispose();
  unbindWindowSystem();
  scheduler.dispose();
  uninstallEnvironment();
  host.environment.dispose();
});

/** Let the desktop's scheduled hide/close completions run. */
function elapse(milliseconds: number): void {
  scheduler.advance(milliseconds);
}

interface DoubleOptions {
  readonly group?: string;
  readonly groupLead?: boolean;
  readonly alwaysOnTop?: boolean;
  readonly question?: boolean;
  readonly onApply?: (patch: Partial<WindowFrameProjectionState>) => void;
}

/** A mounted semantic Window double registered with the desktop. */
function semanticWindow(options: DoubleOptions = {}): {
  readonly window: Window;
  readonly registration: DesktopWindowRegistration;
} {
  let revision = 0;
  let zIndex = 0;
  let lifecycle = "mounted";
  const cleanups: Array<() => void> = [];
  let state: WindowFrameProjectionState = {
    visible: true,
    minimized: false,
    active: true,
    closed: false,
    collapsed: false,
    maximized: false,
    attention: false,
    offDesktop: false,
    taskButtonHidden: false,
    pinned: false,
    unsaved: false,
  };
  const facade = {
    frameId: () => 1,
    frameState: () => state,
    captureFrameTransition: () => {
      const accepted = revision;
      return { state, revision: accepted, current: () => accepted === revision };
    },
    applyFrameState: (patch: Partial<WindowFrameProjectionState>) => {
      state = { ...state, ...patch };
      const accepted = ++revision;
      options.onApply?.(patch);
      return { state, revision: accepted, current: () => accepted === revision };
    },
    selectInputLead: () => {},
    releaseInputFocus: () => {},
    blockTitlePress: () => () => {},
    setGeometry: (geometry: { zIndex?: number | null }) => {
      if (geometry.zIndex != null) zIndex = geometry.zIndex;
      return semantic;
    },
    frame: () => ({ left: 0, top: 0, width: 200, height: 100 }),
    authoredGeometry: () => ({ left: null, top: null, width: null, height: null, zIndex }),
    group: () => options.group ?? null,
    isGroupLead: () => options.groupLead ?? false,
    canMinimize: () => true,
    isAlwaysOnTop: () => options.alwaysOnTop ?? false,
    isQuestion: () => options.question ?? false,
    usesIndependentStack: () => false,
    app: () => "probe",
    label: () => "Draft",
    own: (cleanup: () => void) => {
      cleanups.push(cleanup);
      return semantic;
    },
    dispose: () => {
      if (lifecycle === "disposed") return;
      lifecycle = "disposed";
      for (const cleanup of cleanups.splice(0).reverse()) cleanup();
    },
    _presentationAlive: () => lifecycle !== "disposed",
    get lifecycle() {
      return lifecycle;
    },
  };
  const semantic: Window = facade as unknown as Window;
  adapterReleases.push(registerWindowSystemAdapter(semantic, windowSystemDouble(facade)));
  const registration = windowSystem.register(semantic);
  semantic.own(() => {
    clearWindowPolicyState(semantic);
    registration.unregister();
  });
  live.add(semantic);
  return { window: semantic, registration };
}

test("minimize preserves an unsaved window without entering close policy", () => {
  const { window: win } = semanticWindow();
  win.applyFrameState({ unsaved: true });

  minimizeWindow(win);

  expect(win.frameState()).toMatchObject({
    minimized: true,
    active: false,
    visible: true,
    closed: false,
    unsaved: true,
  });
});

test("raising another window clears an attached sheet's shared stacking slot", () => {
  const { window: parent } = semanticWindow();
  const { window: other } = semanticWindow();
  windowSystem.bringToFront(parent);
  const { window: sheet } = semanticWindow();
  const release = windowSystem.presentTransient(sheet, parent);
  try {
    const z = (win: Window) => win.authoredGeometry().zIndex ?? 0;
    expect(z(parent)).toBeLessThan(z(sheet));

    windowSystem.bringToFront(other);
    expect(z(other)).toBeGreaterThan(z(sheet));

    windowSystem.bringToFront(parent);
    expect(z(parent)).toBeGreaterThan(z(other));
    expect(z(sheet)).toBeGreaterThan(z(parent));
  } finally {
    release();
  }
});

test("a sheet is active exactly while its parent is: focus inside it shows", () => {
  const { window: parent } = semanticWindow();
  const { window: other } = semanticWindow();
  windowSystem.bringToFront(parent);
  const { window: sheet } = semanticWindow();
  const release = windowSystem.presentTransient(sheet, parent);
  try {
    expect(parent.frameState().active).toBe(true);
    expect(sheet.frameState().active).toBe(true);
    // The parent's lead stays the active window; the sheet only shares it.
    expect(windowSystem.activeWindow()).toBe(parent);

    windowSystem.bringToFront(other);
    expect(parent.frameState().active).toBe(false);
    expect(sheet.frameState().active).toBe(false);

    // Pressing the parent (or the sheet) brings both back.
    windowSystem.bringToFront(sheet);
    expect(parent.frameState().active).toBe(true);
    expect(sheet.frameState().active).toBe(true);
    expect(other.frameState().active).toBe(false);
  } finally {
    release();
  }
});

test("a sheet opened on a background window stays inactive until its parent is raised", () => {
  const { window: parent } = semanticWindow();
  const { window: foreground } = semanticWindow();
  windowSystem.bringToFront(foreground);
  const { window: sheet } = semanticWindow();
  const release = windowSystem.presentTransient(sheet, parent);
  try {
    expect(sheet.frameState().active).toBe(false);
    windowSystem.bringToFront(parent);
    expect(sheet.frameState().active).toBe(true);
  } finally {
    release();
  }
});

test("a screen modal is active while it is up: focus inside it shows", () => {
  const { window: other } = semanticWindow();
  windowSystem.bringToFront(other);
  const { window: modal } = semanticWindow();
  // A window mounts inactive; admission is what activates a modal.
  modal.applyFrameState({ active: false });
  const release = windowSystem.presentTransient(modal, null);
  try {
    expect(modal.frameState().active).toBe(true);
    // A press anywhere goes to the modal, and it stays active.
    windowSystem.bringToFront(other);
    expect(modal.frameState().active).toBe(true);
  } finally {
    release();
  }
});

test("raising an ordinary window leaves a screen modal in its higher band", () => {
  const { window: other } = semanticWindow();
  const { window: modal } = semanticWindow();
  const release = windowSystem.presentTransient(modal, null);
  try {
    windowSystem.bringToFront(other);
    expect(other.authoredGeometry().zIndex ?? 0).toBeLessThan(modal.authoredGeometry().zIndex ?? 0);
  } finally {
    release();
  }
});

test("opening a sheet on a background window keeps it below the foreground window", () => {
  const { window: parent } = semanticWindow();
  const { window: foreground } = semanticWindow();
  windowSystem.bringToFront(foreground);
  const { window: sheet } = semanticWindow();
  const release = windowSystem.presentTransient(sheet, parent);
  try {
    const z = (win: Window) => win.authoredGeometry().zIndex ?? 0;
    expect(z(parent)).toBeLessThan(z(sheet));
    expect(z(sheet)).toBeLessThan(z(foreground));
  } finally {
    release();
  }
});

test("pressing a sheet parent's frame can raise parent and sheet while the sheet owns input", () => {
  const { window: parent } = semanticWindow();
  const { window: other } = semanticWindow();
  const { window: sheet } = semanticWindow();
  const release = windowSystem.presentTransient(sheet, parent);
  try {
    windowSystem.bringToFront(other);
    expect(windowSystem.acceptsWindowInput(parent)).toBe(false);
    expect(windowSystem.bringToFront(parent)?.current()).toBe(true);
    const z = (win: Window) => win.authoredGeometry().zIndex ?? 0;
    expect(z(other)).toBeLessThan(z(parent));
    expect(z(parent)).toBeLessThan(z(sheet));
  } finally {
    release();
  }
});

test("repeated raises keep the clicked window above the other and its sheet across z-band wraps", () => {
  const { window: background } = semanticWindow();
  const { window: parent } = semanticWindow();
  const { window: other } = semanticWindow();
  const { window: sheet } = semanticWindow();
  const release = windowSystem.presentTransient(sheet, parent);
  try {
    const z = (win: Window) => win.authoredGeometry().zIndex ?? 0;
    for (let raise = 0; raise < 2000; raise++) {
      const target = raise % 2 === 0 ? other : parent;
      expect(windowSystem.bringToFront(target)?.current()).toBe(true);
      expect(z(parent)).toBeLessThan(z(sheet));
      expect(z(background)).toBeLessThan(Math.min(z(parent), z(other)));
      expect(z(target === parent ? sheet : other)).toBeGreaterThan(
        z(target === parent ? other : sheet),
      );
      expect(Math.max(z(background), z(parent), z(other), z(sheet))).toBeLessThan(
        WINDOW_Z.alwaysOnTop,
      );
    }
  } finally {
    release();
  }
});

test("questions about permission lie over the windows that stay on top", () => {
  const { window: parent } = semanticWindow();
  const { window: other } = semanticWindow();
  const { window: onTop } = semanticWindow({ alwaysOnTop: true });
  const { window: sheet } = semanticWindow({ question: true });
  const { window: floating } = semanticWindow({ question: true });
  const z = (win: Window) => win.authoredGeometry().zIndex ?? 0;
  const release = windowSystem.presentTransient(sheet, parent);
  try {
    for (let raise = 0; raise < 600; raise++) {
      const [front, behind] = raise % 2 ? [sheet, floating] : [floating, sheet];
      windowSystem.frontQuestion(front);
      windowSystem.bringToFront(onTop);
      windowSystem.bringToFront(raise % 3 ? other : parent);
      expect(z(parent)).toBeLessThan(WINDOW_Z.alwaysOnTop);
      expect(z(behind)).toBeGreaterThan(z(onTop));
      expect(z(front)).toBeGreaterThan(z(behind));
      // Over menus and popovers too, and under the saver and the lock.
      expect(z(front)).toBeGreaterThan(Z_LAYERS.menu);
      expect(z(front)).toBeLessThan(Z_LAYERS.saver);
      expect(z(behind)).toBeLessThan(Z_LAYERS.dialog);
    }
  } finally {
    windowSystem.frontQuestion(null);
    release();
  }
});

test("showSingleWindow does not reopen a window closed by its phase-one observer", () => {
  let closedByObserver = false;
  let win!: Window;
  win = semanticWindow({
    onApply: (patch) => {
      if (patch.visible === false && patch.closed === false && !closedByObserver) {
        closedByObserver = true;
        win.applyFrameState({ closed: true });
      }
    },
  }).window;

  showSingleWindow(win);

  expect(win.frameState()).toMatchObject({ closed: true, visible: false });
});

test("showSingleWindow stops when activation disposes its exact registration", () => {
  let registration: DesktopWindowRegistration | null = null;
  const created = semanticWindow({
    onApply: (patch) => {
      if (patch.active === true) registration?.unregister();
    },
  });
  registration = created.registration;

  expect(() => {
    showSingleWindow(created.window);
  }).not.toThrow();
  expect(windowSystem.windows()).not.toContain(created.window);
});

test("close publishes its semantic close event only after the shared prompt accepts", async () => {
  const { window: win } = semanticWindow();
  const closing: unknown[] = [];
  const stop = on(TOPIC_BEFORE_CLOSE, (value) => closing.push(value));
  try {
    setWindowClosePrompt(win, () => fixturePromise(() => false));
    expect(await closeWindow(win)).toBe(false);
    expect(closing).toEqual([]);
    expect(win.lifecycle).toBe("mounted");

    setWindowClosePrompt(win, () => fixturePromise(() => true));
    expect(await closeWindow(win)).toBe(true);
    expect(closing).toEqual([win]);
    // The close effect still plays: the window leaves after it.
    expect(win.lifecycle).toBe("mounted");
    elapse(250);
    expect(win.lifecycle).toBe("disposed");
  } finally {
    stop();
  }
});

test("a close action stored on the semantic Window replaces the default close", async () => {
  const { window: win } = semanticWindow();
  let ran = 0;
  setWindowCloseAction(win, () => {
    ran++;
  });
  expect(await closeWindow(win)).toBe(true);
  expect(ran).toBe(1);
  elapse(250);
  expect(win.lifecycle).toBe("mounted");
});

test("an accepted native dismissal action reuses low-level detach without prompting or publishing twice", async () => {
  const { window: win } = semanticWindow();
  let prompts = 0;
  const closing: unknown[] = [];
  const stop = on(TOPIC_BEFORE_CLOSE, (value) => closing.push(value));
  try {
    setWindowClosePrompt(win, () => {
      return fixturePromise(() => {
        prompts++;
        return true;
      });
    });
    setWindowCloseAction(win, () => {
      destroyWindowGroup(win);
    });

    expect(await closeWindow(win)).toBe(true);
    expect(prompts).toBe(1);
    expect(closing).toEqual([win]);
  } finally {
    stop();
  }
});

test("a reopened window suppresses the old hide completion while a current hide completes", () => {
  const { window: current } = semanticWindow();
  const { window: reopened } = semanticWindow();
  const closed: WindowClosedSettlement[] = [];
  const stop = on<WindowClosedSettlement>(TOPIC_WINDOW_CLOSED, (settlement) =>
    closed.push(settlement),
  );
  try {
    hideWindowGroup(current, { skipDirtyCheck: true });
    hideWindowGroup(reopened, { skipDirtyCheck: true });
    showWindowGroup(reopened, { bringToFront: false });
    elapse(550);
    expect(current.frameState()).toMatchObject({ closed: true, minimized: true });
    expect(reopened.frameState()).toMatchObject({
      closed: false,
      minimized: false,
      visible: true,
    });
    expect(closed).toEqual([{ window: current, disposition: "retained" }]);
  } finally {
    stop();
  }
});

test("a hide completion preserves a replacement timer installed by its observer", () => {
  let replaced = false;
  let win!: Window;
  win = semanticWindow({
    onApply: (patch) => {
      if (patch.minimized && !replaced) {
        replaced = true;
        hideWindowGroup(win, { skipDirtyCheck: true });
      }
    },
  }).window;
  const closed: WindowClosedSettlement[] = [];
  const stop = on<WindowClosedSettlement>(TOPIC_WINDOW_CLOSED, (settlement) =>
    closed.push(settlement),
  );
  try {
    hideWindowGroup(win, { skipDirtyCheck: true });
    elapse(525);
    showWindowGroup(win, { bringToFront: false });
    elapse(525);
    expect(replaced).toBe(true);
    expect(win.frameState()).toMatchObject({ closed: false, minimized: false, visible: true });
    expect(closed).toEqual([]);
  } finally {
    stop();
  }
});

test("destroy settles once, after every group member is disposed and off the roster", () => {
  const { window: lead } = semanticWindow({ group: "destroy-group", groupLead: true });
  const { window: sibling } = semanticWindow({ group: "destroy-group" });
  const observed: Array<{ lifecycle: string; roster: number }> = [];
  const stop = on<WindowClosedSettlement>(TOPIC_WINDOW_CLOSED, (settlement) => {
    observed.push({
      lifecycle: settlement.window.lifecycle,
      roster: windowSystem.windows().length,
    });
  });
  try {
    destroyWindowGroup(lead);
    expect(observed).toEqual([]);
    elapse(300);
    expect(lead.lifecycle).toBe("disposed");
    expect(sibling.lifecycle).toBe("disposed");
    expect(observed).toEqual([{ lifecycle: "disposed", roster: 0 }]);
  } finally {
    stop();
  }
});

test("destroy removes and notifies only a wholly current group operation", () => {
  const { window: current } = semanticWindow();
  const { window: reopened } = semanticWindow();
  const closed: WindowClosedSettlement[] = [];
  const stop = on<WindowClosedSettlement>(TOPIC_WINDOW_CLOSED, (settlement) =>
    closed.push(settlement),
  );
  try {
    destroyWindowGroup(current);
    destroyWindowGroup(reopened);
    showWindowGroup(reopened, { bringToFront: false });
    elapse(550);
    expect(current.lifecycle).toBe("disposed");
    expect(reopened.lifecycle).toBe("mounted");
    expect(closed).toEqual([{ window: current, disposition: "detached" }]);
  } finally {
    stop();
  }
});

test("workspace changes during flip minimize release animation state without stale minimization", () => {
  const { window: win } = semanticWindow();
  let complete: (() => void) | undefined;
  const stop = registerWindowEffects({
    ...windowEffects(),
    hostsEnabled: () => false,
    flip: (_members, _target, _direction, done) => {
      complete = done;
    },
  });
  // The taskbar's button for it: where it minimizes to.
  const unpublish = publishWindowAnchor(win, {
    lifecycle: "mounted",
    measure: () => ({ left: 10, top: 600, right: 110, bottom: 630, width: 100, height: 30 }),
  } as unknown as Widget);
  try {
    minimizeWindow(win);
    expect(windowAnimationState(win).animating).toBe(true);
    win.applyFrameState({ offDesktop: true });
    requireFixture(complete, "windows.test.ts:451: expected complete")();
    expect(windowAnimationState(win).animating).toBe(false);
    expect(win.frameState()).toMatchObject({ offDesktop: true, minimized: false });
    win.applyFrameState({ offDesktop: false });
    complete = undefined;
    minimizeWindow(win);
    expect(complete).toBeDefined();
    complete();
    expect(win.frameState().minimized).toBe(true);
    expect(windowAnimationState(win).animating).toBe(false);
  } finally {
    unpublish();
    stop();
  }
});
