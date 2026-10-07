import { registerWindowEffects, windowEffects } from "../platform/renderer/window-effects.ts";
import { windowAnimationState } from "./windows/internal/window-state.ts";
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { DomUiScheduler } from "../platform/renderer/dom-ui-scheduler.ts";
import {
  bindDesktopWindowSystem,
  createDesktopWindowSystem,
} from "./windows/internal/desktop-window-binding.ts";
import { on } from "./bus.ts";
import { windowHandle } from "../platform/renderer/dom/window.ts";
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
import {
  frameStateFor,
  registerSemanticWindow,
  semanticWindowForHandle,
} from "./windows/internal/semantic-window.ts";
import type { Window } from "../gui/toolkit.ts";
import type { WindowClosedSettlement } from "./windows/internal/window-close-events.ts";
import { recordingEnvironment } from "../gui/test-environment.ts";
import { installDesktopEnvironment } from "./environment/internal/ui-environment.ts";
import { listWindowHandles, registerWindow, unregisterWindow } from "./windows/internal/index.ts";
import {
  clearWindowPolicyState,
  setWindowCloseAction,
  setWindowClosePrompt,
} from "./windows/internal/window-policy-state.ts";

let host: ReturnType<typeof recordingEnvironment>;
let uninstallEnvironment = () => {};
const scheduler = new DomUiScheduler(globalThis as unknown as globalThis.Window);
const windowSystem = createDesktopWindowSystem(scheduler);
let unbindWindowSystem = () => {};
const registeredFrames = new Set<ReturnType<typeof windowHandle>>();
const documentDescriptor = Object.getOwnPropertyDescriptor(globalThis, "document");
const observerDescriptor = Object.getOwnPropertyDescriptor(globalThis, "MutationObserver");
const canvasDescriptor = Object.getOwnPropertyDescriptor(globalThis, "HTMLCanvasElement");

beforeAll(() => {
  class FakeMutationObserver {
    observe() {}
    disconnect() {}
  }
  class FakeCanvasElement {}
  Object.defineProperty(globalThis, "document", { configurable: true, value: { body: {} } });
  Object.defineProperty(globalThis, "MutationObserver", {
    configurable: true,
    value: FakeMutationObserver,
  });
  Object.defineProperty(globalThis, "HTMLCanvasElement", {
    configurable: true,
    value: FakeCanvasElement,
  });
  unbindWindowSystem = bindDesktopWindowSystem(windowSystem);
  host = recordingEnvironment();
  uninstallEnvironment = installDesktopEnvironment(host.environment);
});

afterEach(() => {
  for (const frame of registeredFrames) unregisterWindow(frame);
  registeredFrames.clear();
});

afterAll(() => {
  windowSystem.dispose();
  unbindWindowSystem();
  scheduler.dispose();
  uninstallEnvironment();
  host.environment.dispose();
  if (documentDescriptor) Object.defineProperty(globalThis, "document", documentDescriptor);
  else Reflect.deleteProperty(globalThis, "document");
  if (observerDescriptor) Object.defineProperty(globalThis, "MutationObserver", observerDescriptor);
  else Reflect.deleteProperty(globalThis, "MutationObserver");
  if (canvasDescriptor) Object.defineProperty(globalThis, "HTMLCanvasElement", canvasDescriptor);
  else Reflect.deleteProperty(globalThis, "HTMLCanvasElement");
});

function fakeDirtyWindow({ deferDisconnect = false } = {}) {
  const attributes = new Map<string, string>([
    ["data-dirty", "1"],
    ["label", "Draft"],
  ]);
  const classes = new Set(["active", "visible"]);
  const style = {
    left: "0px",
    top: "0px",
    width: "200px",
    height: "100px",
    zIndex: "0",
    setProperty(name: string, value: string) {
      this[name === "z-index" ? "zIndex" : name] = value;
    },
    removeProperty(name: string) {
      delete this[name === "z-index" ? "zIndex" : name];
    },
  } as Record<string, string> & {
    setProperty(name: string, value: string): void;
    removeProperty(name: string): void;
  };
  const element = {
    isConnected: true,
    style,
    classList: {
      contains: (name: string) => classes.has(name),
      toggle: (name: string, force?: boolean) => {
        const enabled = force ?? !classes.has(name);
        if (enabled) classes.add(name);
        else classes.delete(name);
        return enabled;
      },
    },
    dataset: {} as Record<string, string>,
    getAttribute: (name: string) => attributes.get(name) ?? null,
    hasAttribute: (name: string) => attributes.has(name),
    setAttribute: (name: string, value: string) => attributes.set(name, value),
    removeAttribute: (name: string) => attributes.delete(name),
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 200, height: 100 }),
    remove() {
      if (!deferDisconnect) this.isConnected = false;
    },
    finishDisconnect() {
      this.isConnected = false;
    },
  };
  return element;
}

function semanticFrame(
  frame: ReturnType<typeof windowHandle>,
  onApply?: (patch: Partial<ReturnType<typeof frameStateFor>>) => void,
) {
  let revision = 0;
  let zIndex = 0;
  let lifecycle = "mounted";
  let state = {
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
  const semantic = {
    frameId: () => 1,
    frameState: () => state,
    captureFrameTransition: () => {
      const accepted = revision;
      return { state, revision: accepted, current: () => accepted === revision };
    },
    applyFrameState: (patch: Partial<typeof state>) => {
      state = { ...state, ...patch };
      const accepted = ++revision;
      onApply?.(patch);
      return { state, revision: accepted, current: () => accepted === revision };
    },
    selectInputLead: () => {},
    setGeometry: (geometry: { zIndex?: number | null }) => {
      if (geometry.zIndex != null) {
        zIndex = geometry.zIndex;
        frame.setFrame({ zIndex });
      }
      return semantic;
    },
    frame: () => frame.frame(),
    authoredGeometry: () => ({
      left: null,
      top: null,
      width: null,
      height: null,
      zIndex,
    }),
    group: () => frame.group(),
    isGroupLead: () => frame.clusterLead(),
    canMinimize: () => true,
    isAlwaysOnTop: () => frame.alwaysOnTop(),
    usesIndependentStack: () => frame.independentStack(),
    app: () => frame.app(),
    _presentationAlive: () => lifecycle !== "disposed",
    get lifecycle() {
      return lifecycle;
    },
  } as unknown as Window;
  registerSemanticWindow(semantic, frame);
  frame.onDisconnect(() => {
    lifecycle = "disposed";
  });
  registerWindow(frame);
  registeredFrames.add(frame);
  frame.onDisconnect(() => unregisterWindow(frame));
  return frame;
}

test("minimize preserves a dirty window without entering close policy", () => {
  const frame = semanticFrame(windowHandle(fakeDirtyWindow()));

  minimizeWindow(semanticWindowForHandle(frame)!);

  expect(frameStateFor(frame)).toMatchObject({
    minimized: true,
    active: false,
    visible: true,
    closed: false,
  });
  expect(frame.flag("dirty")).toBe(true);
});

test("showSingleWindow does not reopen a window closed by its phase-one observer", () => {
  let closedByObserver = false;
  let frame!: ReturnType<typeof windowHandle>;
  frame = semanticFrame(windowHandle(fakeDirtyWindow()), (patch) => {
    if (patch.visible === false && patch.closed === false && !closedByObserver) {
      closedByObserver = true;
      semanticWindowForHandle(frame)?.applyFrameState({ closed: true });
    }
  });

  showSingleWindow(semanticWindowForHandle(frame)!);

  expect(frameStateFor(frame)).toMatchObject({ closed: true, visible: false });
});

test("showSingleWindow stops when activation disposes its exact registration", () => {
  let frame!: ReturnType<typeof windowHandle>;
  frame = semanticFrame(windowHandle(fakeDirtyWindow()), (patch) => {
    if (patch.active === true) unregisterWindow(frame);
  });

  expect(() => showSingleWindow(semanticWindowForHandle(frame)!)).not.toThrow();
  expect(listWindowHandles()).not.toContain(frame);
});

test("browser close publishes its semantic close event only after the shared prompt accepts", async () => {
  const frame = semanticFrame(windowHandle(fakeDirtyWindow()));
  const semantic = semanticWindowForHandle(frame)!;
  const closing: unknown[] = [];
  const stop = on(TOPIC_BEFORE_CLOSE, (value) => closing.push(value));
  try {
    setWindowClosePrompt(semantic, async () => false);
    expect(await closeWindow(semanticWindowForHandle(frame)!)).toBe(false);
    expect(closing).toEqual([]);
    expect(frame.isConnected()).toBe(true);

    setWindowClosePrompt(semantic, async () => true);
    expect(await closeWindow(semanticWindowForHandle(frame)!)).toBe(true);
    expect(closing).toEqual([semantic]);
    expect(frame.isConnected()).toBe(true);
  } finally {
    clearWindowPolicyState(semantic);
    stop();
  }
});

test("an accepted native dismissal action reuses low-level detach without prompting or publishing twice", async () => {
  const frame = semanticFrame(windowHandle(fakeDirtyWindow()));
  const semantic = semanticWindowForHandle(frame)!;
  let prompts = 0;
  const closing: unknown[] = [];
  const stop = on(TOPIC_BEFORE_CLOSE, (value) => closing.push(value));
  try {
    setWindowClosePrompt(semantic, async () => {
      prompts++;
      return true;
    });
    setWindowCloseAction(semantic, () => destroyWindowGroup(semantic));

    expect(await closeWindow(semanticWindowForHandle(frame)!)).toBe(true);
    expect(prompts).toBe(1);
    expect(closing).toEqual([semantic]);
  } finally {
    clearWindowPolicyState(semantic);
    stop();
  }
});

test("a reopened window suppresses the old hide completion while a current hide completes", async () => {
  const current = semanticFrame(windowHandle(fakeDirtyWindow()));
  const reopened = semanticFrame(windowHandle(fakeDirtyWindow()));
  const closed: WindowClosedSettlement[] = [];
  const stop = on<WindowClosedSettlement>(TOPIC_WINDOW_CLOSED, (settlement) =>
    closed.push(settlement),
  );
  try {
    hideWindowGroup(semanticWindowForHandle(current)!, { skipDirtyCheck: true });
    hideWindowGroup(semanticWindowForHandle(reopened)!, { skipDirtyCheck: true });
    showWindowGroup(semanticWindowForHandle(reopened)!, { bringToFront: false });
    await Bun.sleep(550);
    expect(frameStateFor(current)).toMatchObject({ closed: true, minimized: true });
    expect(frameStateFor(reopened)).toMatchObject({
      closed: false,
      minimized: false,
      visible: true,
    });
    expect(closed).toEqual([{ window: semanticWindowForHandle(current), disposition: "retained" }]);
  } finally {
    stop();
  }
});

test("a hide completion preserves a replacement timer installed by its observer", async () => {
  let replaced = false;
  let frame: ReturnType<typeof windowHandle>;
  frame = semanticFrame(windowHandle(fakeDirtyWindow()), (patch) => {
    if (patch.minimized && !replaced) {
      replaced = true;
      hideWindowGroup(semanticWindowForHandle(frame)!, { skipDirtyCheck: true });
    }
  });
  const closed: WindowClosedSettlement[] = [];
  const stop = on<WindowClosedSettlement>(TOPIC_WINDOW_CLOSED, (settlement) =>
    closed.push(settlement),
  );
  try {
    hideWindowGroup(semanticWindowForHandle(frame)!, { skipDirtyCheck: true });
    await Bun.sleep(525);
    showWindowGroup(semanticWindowForHandle(frame)!, { bringToFront: false });
    await Bun.sleep(525);
    expect(replaced).toBe(true);
    expect(frameStateFor(frame)).toMatchObject({
      closed: false,
      minimized: false,
      visible: true,
    });
    expect(closed).toEqual([]);
  } finally {
    stop();
  }
});

test("adapter destroy settles once after semantic disposal and terminal roster removal", async () => {
  const element = fakeDirtyWindow({ deferDisconnect: true });
  const siblingElement = fakeDirtyWindow();
  element.setAttribute("group", "destroy-group");
  element.setAttribute("group-lead", "");
  siblingElement.setAttribute("group", "destroy-group");
  const frame = semanticFrame(windowHandle(element));
  const sibling = semanticFrame(windowHandle(siblingElement));
  const observed: Array<{ lifecycle: string; roster: number }> = [];
  const stop = on<WindowClosedSettlement>(TOPIC_WINDOW_CLOSED, (settlement) => {
    observed.push({
      lifecycle: settlement.window.lifecycle,
      roster: listWindowHandles().length,
    });
  });
  try {
    destroyWindowGroup(semanticWindowForHandle(frame)!);
    await Bun.sleep(300);

    expect(observed).toEqual([]);
    expect(listWindowHandles()).toContain(frame);
    expect(sibling.isConnected()).toBe(false);
    element.finishDisconnect();
    frame._sweepDisconnect();
    frame._sweepDisconnect();
    sibling._sweepDisconnect();

    expect(frame.isConnected()).toBe(false);
    expect(observed).toEqual([{ lifecycle: "disposed", roster: 0 }]);
  } finally {
    stop();
  }
});

test("destroy removes and notifies only a wholly current group operation", async () => {
  const current = semanticFrame(windowHandle(fakeDirtyWindow()));
  const reopened = semanticFrame(windowHandle(fakeDirtyWindow()));
  const currentWindow = semanticWindowForHandle(current);
  const closed: WindowClosedSettlement[] = [];
  const stop = on<WindowClosedSettlement>(TOPIC_WINDOW_CLOSED, (settlement) =>
    closed.push(settlement),
  );
  try {
    destroyWindowGroup(semanticWindowForHandle(current)!);
    destroyWindowGroup(semanticWindowForHandle(reopened)!);
    showWindowGroup(semanticWindowForHandle(reopened)!, { bringToFront: false });
    await Bun.sleep(550);
    expect(current.isConnected()).toBe(false);
    expect(reopened.isConnected()).toBe(true);
    expect(closed).toEqual([{ window: currentWindow, disposition: "detached" }]);
  } finally {
    stop();
  }
});

test("workspace changes during flip minimize release animation state without stale minimization", () => {
  const frame = semanticFrame(windowHandle(fakeDirtyWindow()));
  const win = semanticWindowForHandle(frame)!;
  let complete: (() => void) | undefined;
  const stop = registerWindowEffects({
    ...windowEffects(),
    hostsEnabled: () => false,
    minimizeTarget: () => ({ left: 10, top: 600, width: 100, height: 30 }),
    flip: (_members, _target, _direction, done) => {
      complete = done;
    },
  });
  try {
    minimizeWindow(win);
    expect(windowAnimationState(win).animating).toBe(true);
    win.applyFrameState({ offDesktop: true });
    complete!();
    expect(windowAnimationState(win).animating).toBe(false);
    expect(win.frameState()).toMatchObject({ offDesktop: true, minimized: false });
    win.applyFrameState({ offDesktop: false });
    complete = undefined;
    minimizeWindow(win);
    expect(complete).toBeDefined();
    complete!();
    expect(win.frameState().minimized).toBe(true);
    expect(windowAnimationState(win).animating).toBe(false);
  } finally {
    stop();
  }
});
