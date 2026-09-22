import { describe, expect, test } from "bun:test";
import { Window } from "../../sdk/gui/toolkit.ts";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { ManualUiScheduler } from "../../sdk/platform/ui-scheduler.ts";
import type { WindowClosedSettlement } from "../window-close-events.ts";
import { DesktopWindowSystem } from "./desktop-window-system.ts";

type FrameState = ReturnType<Window["frameState"]>;

function callbacks() {
  const opened: Window[] = [];
  const closed: WindowClosedSettlement[] = [];
  let changed = 0;
  return {
    value: {
      windowsChanged: () => changed++,
      windowOpened: (window: Window) => opened.push(window),
      windowClosed: (settlement: WindowClosedSettlement) => closed.push(settlement),
    },
    opened,
    closed,
    changed: () => changed,
  };
}

function fakeWindow(options: {
  app: string;
  group?: string;
  lead?: boolean;
  left?: number;
  alwaysOnTop?: boolean;
  independentStack?: boolean;
}) {
  let revision = 0;
  let zIndex: number | null = 0;
  let lifecycle = "mounted";
  let state: FrameState = {
    visible: true,
    minimized: false,
    active: false,
    closed: false,
    collapsed: false,
    maximized: false,
    attention: false,
    offDesktop: false,
    taskButtonHidden: false,
    pinned: false,
  };
  const selected: boolean[] = [];
  const hooks: {
    apply?: (patch: Partial<FrameState>) => void;
    geometry?: () => void;
    frameState?: () => void;
    input?: (value: boolean) => void;
  } = {};
  const window = {
    get lifecycle() {
      return lifecycle;
    },
    app: () => options.app,
    group: () => options.group ?? null,
    isGroupLead: () => options.lead === true,
    isAlwaysOnTop: () => options.alwaysOnTop === true,
    usesIndependentStack: () => options.independentStack === true,
    frame: () => ({ left: options.left ?? 0, top: 0, width: 200, height: 100 }),
    authoredGeometry: () => ({ left: null, top: null, width: null, height: null, zIndex }),
    frameState: () => {
      hooks.frameState?.();
      return state;
    },
    applyFrameState: (patch: Partial<FrameState>) => {
      state = { ...state, ...patch };
      const accepted = ++revision;
      hooks.apply?.(patch);
      return { state, revision: accepted, current: () => accepted === revision };
    },
    setGeometry: (geometry: { zIndex?: number | null }) => {
      if ("zIndex" in geometry) zIndex = geometry.zIndex ?? null;
      hooks.geometry?.();
      return window;
    },
    selectInputLead: (value: boolean) => {
      selected.push(value);
      hooks.input?.(value);
      return window;
    },
  } as unknown as Window;
  return {
    window,
    hooks,
    selected,
    state: () => state,
    zIndex: () => zIndex,
    dispose: () => {
      lifecycle = "disposed";
    },
  };
}

function frameResult(left = 0) {
  return {
    type: "window-frame" as const,
    result: {
      type: "frame" as const,
      frame: { left, top: 0, width: 200, height: 100 },
    },
  };
}

describe("DesktopWindowSystem", () => {
  test("two recording desktops isolate semantic roster, activation, and scheduler ownership", () => {
    const a = recordingEnvironment();
    const b = recordingEnvironment();
    const eventsA = callbacks();
    const eventsB = callbacks();
    const systemA = new DesktopWindowSystem(a.scheduler, eventsA.value);
    const systemB = new DesktopWindowSystem(b.scheduler, eventsB.value);
    const windowA = new Window({ frame: { name: "A" } });
    const windowB = new Window({ frame: { name: "B" } });
    a.environment.mount(windowA);
    b.environment.mount(windowB);
    windowA.configure({ app: "same" });
    windowB.configure({ app: "same" });

    const registrationA = systemA.register(windowA);
    const registrationB = systemB.register(windowB);
    let ranA = 0;
    let ranB = 0;
    registrationA.delay(10, () => ranA++);
    registrationB.delay(10, () => ranB++);
    a.renderer.commandResults.push(frameResult(0));
    systemA.bringToFront(windowA);

    expect(systemA.windows()).toEqual([windowA]);
    expect(systemB.windows()).toEqual([windowB]);
    expect(windowA.isActive()).toBe(true);
    expect(windowB.isActive()).toBe(false);
    expect(eventsA.opened).toEqual([windowA]);
    expect(eventsB.opened).toEqual([windowB]);

    b.scheduler.advance(10);
    expect([ranA, ranB]).toEqual([0, 1]);
    a.scheduler.advance(10);
    expect([ranA, ranB]).toEqual([1, 1]);

    systemA.dispose();
    expect(systemA.windows()).toEqual([]);
    expect(systemA.activeWindow()).toBeNull();
    expect(registrationA.current()).toBe(false);
    expect(systemB.windows()).toEqual([windowB]);
    systemB.dispose();
    a.environment.dispose();
    b.environment.dispose();
  });

  test("group activation raises an owner below the group and selects only its lead", () => {
    const scheduler = new ManualUiScheduler();
    const events = callbacks();
    const system = new DesktopWindowSystem(scheduler, events.value);
    const owner = fakeWindow({ app: "owner", left: 0 });
    const lead = fakeWindow({ app: "cluster", group: "g", lead: true, left: 220 });
    const sibling = fakeWindow({ app: "cluster", group: "g", left: 440 });
    const unrelated = fakeWindow({ app: "other", left: 700 });
    system.register(owner.window);
    system.register(lead.window);
    system.register(sibling.window);
    system.register(unrelated.window);
    system.setOwner(sibling.window, owner.window);
    system.bringToFront(unrelated.window);

    const receipt = system.bringToFront(sibling.window);

    expect(receipt?.current()).toBe(true);
    expect(owner.zIndex()).toBeLessThan(lead.zIndex()!);
    expect(lead.zIndex()).toBeLessThan(sibling.zIndex()!);
    expect(lead.state().active).toBe(true);
    expect(sibling.state().active).toBe(true);
    expect(unrelated.state().active).toBe(false);
    expect(lead.selected).toEqual([true]);
    expect(sibling.selected).toEqual([]);
    system.dispose();
    scheduler.dispose();
  });

  test("a reentrant activation supersedes every remaining write from the older raise", () => {
    const scheduler = new ManualUiScheduler();
    const events = callbacks();
    const system = new DesktopWindowSystem(scheduler, events.value);
    const first = fakeWindow({ app: "first" });
    const second = fakeWindow({ app: "second", left: 300 });
    const third = fakeWindow({ app: "third", left: 600 });
    system.register(first.window);
    system.register(second.window);
    system.register(third.window);
    system.bringToFront(first.window);
    first.hooks.apply = (patch) => {
      if (patch.active === false) system.bringToFront(third.window);
    };

    expect(system.bringToFront(second.window)).toBeNull();
    expect(second.state().active).toBe(false);
    expect(third.state().active).toBe(true);
    expect(system.activeWindow()).toBe(third.window);
    system.dispose();
    scheduler.dispose();
  });

  test("exact lifetimes cancel stale delays and settle detach once after terminal removal", () => {
    const scheduler = new ManualUiScheduler();
    const events = callbacks();
    const system = new DesktopWindowSystem(scheduler, events.value);
    const first = fakeWindow({ app: "probe" });
    const firstRegistration = system.register(first.window);
    let staleRuns = 0;
    firstRegistration.delay(10, () => staleRuns++);
    const settleFirst = firstRegistration.detachedSettlement();

    firstRegistration.unregister();
    first.dispose();
    settleFirst();
    settleFirst();
    scheduler.advance(10);

    expect(staleRuns).toBe(0);
    expect(events.closed).toEqual([{ window: first.window, disposition: "detached" }]);

    const second = fakeWindow({ app: "probe" });
    const oldRegistration = system.register(second.window);
    const staleWhileCurrent = oldRegistration.detachedSettlement();
    const staleAfterCurrentEnds = oldRegistration.detachedSettlement();
    oldRegistration.unregister();
    const currentRegistration = system.register(second.window);
    staleWhileCurrent();
    oldRegistration.unregister();
    currentRegistration.unregister();
    staleAfterCurrentEnds();

    expect(currentRegistration.current()).toBe(false);
    expect(system.windows()).toEqual([]);
    expect(events.closed).toHaveLength(1);
    system.dispose();
    scheduler.dispose();
  });

  test("opened-callback reentrancy cannot publish a stale registration change", () => {
    const scheduler = new ManualUiScheduler();
    const target = fakeWindow({ app: "probe" });
    let system!: DesktopWindowSystem;
    let changed = 0;
    system = new DesktopWindowSystem(scheduler, {
      windowsChanged: () => changed++,
      windowOpened: (window) => system.registration(window)?.unregister(),
      windowClosed: () => {},
    });

    const registration = system.register(target.window);

    expect(registration.current()).toBe(false);
    expect(system.windows()).toEqual([]);
    expect(changed).toBe(1);
    system.dispose();
    scheduler.dispose();
  });

  test("dispose empties policy state and cancels actual scheduler work", () => {
    const scheduler = new ManualUiScheduler();
    const events = callbacks();
    const system = new DesktopWindowSystem(scheduler, events.value);
    const target = fakeWindow({ app: "probe" });
    const registration = system.register(target.window);
    system.bringToFront(target.window);
    let ran = 0;
    registration.delay(20, () => ran++);
    const settle = registration.detachedSettlement();

    expect(scheduler.pending).toBe(1);
    expect(system.activeWindow()).toBe(target.window);
    system.dispose();

    expect(scheduler.pending).toBe(0);
    expect(system.windows()).toEqual([]);
    expect(system.activeWindow()).toBeNull();
    expect(system.registration(target.window)).toBeNull();
    expect(registration.current()).toBe(false);
    settle();
    scheduler.advance(20);
    expect(ran).toBe(0);
    expect(events.closed).toEqual([]);
    scheduler.dispose();
  });

  test("terminal cleanup completes when clearing the input lead throws", () => {
    const scheduler = new ManualUiScheduler();
    const events = callbacks();
    const system = new DesktopWindowSystem(scheduler, events.value);
    const target = fakeWindow({ app: "probe" });
    const registration = system.register(target.window);
    system.bringToFront(target.window);
    let delayed = 0;
    let terminal = 0;
    registration.delay(20, () => delayed++);
    registration.onTerminal(() => terminal++);
    target.hooks.input = (selected) => {
      if (!selected) throw new Error("input cleanup failed");
    };

    expect(() => registration.unregister()).toThrow("input cleanup failed");
    expect(system.windows()).toEqual([]);
    expect(system.activeWindow()).toBeNull();
    expect(system.registration(target.window)).toBeNull();
    expect(registration.current()).toBe(false);
    expect(scheduler.pending).toBe(0);
    expect(terminal).toBe(1);

    scheduler.advance(20);
    expect(delayed).toBe(0);
    expect(() => registration.unregister()).not.toThrow();
    system.dispose();
    scheduler.dispose();
  });

  test("owner edges cannot survive either endpoint registration generation", () => {
    const scheduler = new ManualUiScheduler();
    const system = new DesktopWindowSystem(scheduler, callbacks().value);
    const owner = fakeWindow({ app: "owner" });
    const child = fakeWindow({ app: "child", left: 240 });
    let ownerRegistration = system.register(owner.window);
    system.register(child.window);
    system.setOwner(child.window, owner.window);

    ownerRegistration.unregister();
    ownerRegistration = system.register(owner.window);
    const ownerZ = owner.zIndex();
    system.bringToFront(child.window);

    expect(ownerRegistration.current()).toBe(true);
    expect(owner.zIndex()).toBe(ownerZ);
    system.dispose();
    scheduler.dispose();
  });

  test("a direct accepted revision supersedes an older deactivation receipt", () => {
    const scheduler = new ManualUiScheduler();
    const system = new DesktopWindowSystem(scheduler, callbacks().value);
    const first = fakeWindow({ app: "first" });
    const second = fakeWindow({ app: "second", left: 300 });
    system.register(first.window);
    system.register(second.window);
    system.bringToFront(first.window);
    first.hooks.apply = (patch) => {
      if (patch.active === false) first.window.applyFrameState({ attention: true });
    };

    expect(system.bringToFront(second.window)).toBeNull();
    expect(second.state().active).toBe(false);
    expect(first.state()).toMatchObject({ active: false, attention: true });
    expect(first.selected).toEqual([true]);
    system.dispose();
    scheduler.dispose();
  });

  test("a later group callback cannot select a superseded requested lead", () => {
    const scheduler = new ManualUiScheduler();
    const system = new DesktopWindowSystem(scheduler, callbacks().value);
    const lead = fakeWindow({ app: "group", group: "group", lead: true });
    const sibling = fakeWindow({ app: "group", group: "group", left: 220 });
    system.register(lead.window);
    system.register(sibling.window);
    sibling.hooks.apply = (patch) => {
      if (patch.active === true) lead.window.applyFrameState({ active: false, visible: false });
    };

    expect(system.bringToFront(lead.window)).toBeNull();
    expect(lead.state()).toMatchObject({ active: false, visible: false });
    expect(lead.selected).toEqual([]);
    system.dispose();
    scheduler.dispose();
  });

  test("focusPrevious skips an unregistered active window before reading disposed state", () => {
    const scheduler = new ManualUiScheduler();
    const system = new DesktopWindowSystem(scheduler, callbacks().value);
    const stale = fakeWindow({ app: "stale" });
    const fallback = fakeWindow({ app: "fallback", left: 300 });
    const staleRegistration = system.register(stale.window);
    system.register(fallback.window);
    system.bringToFront(stale.window);
    staleRegistration.unregister();
    stale.hooks.frameState = () => {
      throw new Error("disposed state must not be read");
    };

    expect(() => system.focusPrevious()).not.toThrow();
    expect(fallback.state().active).toBe(true);
    system.dispose();
    scheduler.dispose();
  });
});
