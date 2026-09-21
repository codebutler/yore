import { expect, test } from "bun:test";
import { on } from "./bus.ts";
import { windowHandle } from "../sdk/platform/window.ts";
import {
  hideWindowGroup,
  destroyWindowGroup,
  minimizeWindow,
  showWindowGroup,
  showSingleWindow,
  TOPIC_WINDOW_CLOSED,
} from "./window-actions.ts";
import {
  frameStateFor,
  registerSemanticWindow,
  semanticWindowForHandle,
} from "./window-manager/semantic-window.ts";
import type { Window } from "../sdk/gui/toolkit.ts";
import type { WindowClosedSettlement } from "./window-close-events.ts";

function fakeDirtyWindow() {
  const attributes = new Map<string, string>([
    ["data-dirty", "1"],
    ["label", "Draft"],
  ]);
  const classes = new Set(["active", "visible"]);
  return {
    isConnected: true,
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
    remove() {
      this.isConnected = false;
    },
  };
}

function semanticFrame(
  frame: ReturnType<typeof windowHandle>,
  onApply?: (patch: Partial<ReturnType<typeof frameStateFor>>) => void,
) {
  let revision = 0;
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
  };
  registerSemanticWindow(
    {
      frameState: () => state,
      applyFrameState: (patch: Partial<typeof state>) => {
        state = { ...state, ...patch };
        const accepted = ++revision;
        onApply?.(patch);
        return { state, revision: accepted, current: () => accepted === revision };
      },
      selectInputLead: () => {},
    } as Window,
    frame,
  );
  return frame;
}

test("minimize preserves a dirty window without entering close policy", () => {
  const frame = windowHandle(fakeDirtyWindow());
  let revision = 0;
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
  };
  registerSemanticWindow(
    {
      frameState: () => state,
      applyFrameState: (patch: Partial<typeof state>) => {
        state = { ...state, ...patch };
        const accepted = ++revision;
        return { state, revision: accepted, current: () => accepted === revision };
      },
      selectInputLead: () => {},
    } as Window,
    frame,
  );

  minimizeWindow(frame);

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
  const frame = semanticFrame(windowHandle(fakeDirtyWindow()));
  let revision = 0;
  let state = { ...frameStateFor(frame) };
  registerSemanticWindow(
    {
      frameState: () => state,
      applyFrameState: (patch: Partial<typeof state>) => {
        state = { ...state, ...patch };
        const accepted = ++revision;
        if (patch.visible === false && patch.closed === false && !closedByObserver) {
          closedByObserver = true;
          state = { ...state, closed: true };
          revision++;
        }
        return { state, revision: accepted, current: () => accepted === revision };
      },
      selectInputLead: () => {},
    } as Window,
    frame,
  );

  showSingleWindow(frame);

  expect(frameStateFor(frame)).toMatchObject({ closed: true, visible: false });
});

test("a reopened window suppresses the old hide completion while a current hide completes", async () => {
  const current = semanticFrame(windowHandle(fakeDirtyWindow()));
  const reopened = semanticFrame(windowHandle(fakeDirtyWindow()));
  const closed: WindowClosedSettlement[] = [];
  const stop = on<WindowClosedSettlement>(TOPIC_WINDOW_CLOSED, (settlement) =>
    closed.push(settlement),
  );
  try {
    hideWindowGroup(current, { skipDirtyCheck: true });
    hideWindowGroup(reopened, { skipDirtyCheck: true });
    showWindowGroup(reopened, { bringToFront: false });
    await new Promise((resolve) => setTimeout(resolve, 550));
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
      hideWindowGroup(frame, { skipDirtyCheck: true });
    }
  });
  const closed: WindowClosedSettlement[] = [];
  const stop = on<WindowClosedSettlement>(TOPIC_WINDOW_CLOSED, (settlement) =>
    closed.push(settlement),
  );
  try {
    hideWindowGroup(frame, { skipDirtyCheck: true });
    await new Promise((resolve) => setTimeout(resolve, 525));
    showWindowGroup(frame, { bringToFront: false });
    await new Promise((resolve) => setTimeout(resolve, 525));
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

test("destroy removes and notifies only a wholly current group operation", async () => {
  const current = semanticFrame(windowHandle(fakeDirtyWindow()));
  const reopened = semanticFrame(windowHandle(fakeDirtyWindow()));
  const currentWindow = semanticWindowForHandle(current);
  const closed: WindowClosedSettlement[] = [];
  const stop = on<WindowClosedSettlement>(TOPIC_WINDOW_CLOSED, (settlement) =>
    closed.push(settlement),
  );
  try {
    destroyWindowGroup(current);
    destroyWindowGroup(reopened);
    showWindowGroup(reopened, { bringToFront: false });
    await new Promise((resolve) => setTimeout(resolve, 550));
    expect(current.isConnected()).toBe(false);
    expect(reopened.isConnected()).toBe(true);
    expect(closed).toEqual([{ window: currentWindow, disposition: "detached" }]);
  } finally {
    stop();
  }
});
