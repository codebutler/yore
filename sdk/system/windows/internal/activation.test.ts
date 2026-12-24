import { fixturePromise } from "../../../std/testing/promise.ts";
import { required as requireFixture } from "../../../std/testing/required.ts";
import { registerWindowSystemAdapter } from "../../../gui/internal/window-system-adapters.ts";
import { windowSystemDouble } from "../../../gui/internal/testing/window-system-double.ts";
import { afterEach, describe, expect, test } from "bun:test";
import { Input, Window } from "../../../gui/toolkit.ts";
import { recordingEnvironment, recordingWindowEnvironment } from "../../../gui/test-environment.ts";
import { ManualUiScheduler } from "../../../platform/ui-scheduler.ts";
import type { WindowClosedSettlement } from "./window-close-events.ts";
import { DesktopWindowSystem } from "./desktop-window-system.ts";
import { clearWindowPolicyState, setWindowClosePrompt } from "./window-policy-state.ts";

type FrameState = ReturnType<Window["frameState"]>;

function callbacks() {
  const opened: Window[] = [];
  const closed: WindowClosedSettlement[] = [];
  let changed = 0;
  return {
    value: {
      windowsChanged: () => changed++,
      windowOpened: (window: Window) => opened.push(window),
      windowClosing: () => {},
      windowClosed: (settlement: WindowClosedSettlement) => closed.push(settlement),
    },
    opened,
    closed,
    changed: () => changed,
  };
}

const adapterReleases: Array<() => void> = [];
afterEach(() => {
  for (const release of adapterReleases.splice(0).reverse()) release();
});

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
    unsaved: false,
  };
  const selected: boolean[] = [];
  const fallbacks: Array<Window | undefined> = [];
  const pressActivations: Array<{ pointerId: number; activated: boolean }> = [];
  let released = 0;
  const hooks: {
    apply?: (patch: Partial<FrameState>) => void;
    geometry?: () => void;
    frameState?: () => void;
    input?: (value: boolean) => void;
    dispose?: () => void;
  } = {};
  const facade = {
    _presentationAlive: () => lifecycle !== "disposed",
    get lifecycle() {
      return lifecycle;
    },
    app: () => options.app,
    canMinimize: () => true,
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
    selectInputLead: (value: boolean, fallback?: Window) => {
      selected.push(value);
      fallbacks.push(fallback);
      hooks.input?.(value);
      return window;
    },
    notePointerActivation: (pointerId: number, activated: boolean) => {
      pressActivations.push({ pointerId, activated });
    },
    releaseInputFocus: () => {
      released++;
      return window;
    },
    dispose: () => {
      if (lifecycle === "disposed") return;
      lifecycle = "disposed";
      hooks.dispose?.();
    },
  };
  const window: Window = facade as unknown as Window;
  adapterReleases.push(registerWindowSystemAdapter(window, windowSystemDouble(facade)));
  return {
    window,
    hooks,
    selected,
    fallbacks,
    pressActivations,
    released: () => released,
    state: () => state,
    zIndex: () => zIndex,
    dispose: () => {
      window.dispose();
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
  test("activation publishes the new lead after updating the stack", async () => {
    const leads: Array<string | null> = [];
    let system!: DesktopWindowSystem;
    system = new DesktopWindowSystem(new ManualUiScheduler(), {
      windowsChanged: () => leads.push(system.activeGroup()),
      windowOpened: () => {},
      windowClosing: () => {},
      windowClosed: () => {},
    });
    const wine = fakeWindow({ app: "wine", group: "wine-1" });
    const buzz = fakeWindow({ app: "buzz", group: "buzz-1" });
    system.register(wine.window);
    system.register(buzz.window);
    leads.length = 0;
    try {
      system.bringToFront(wine.window);
      await Promise.resolve();
      system.bringToFront(buzz.window);
      await Promise.resolve();
      system.bringToFront(wine.window);
      await Promise.resolve();
      expect(wine.state().active).toBe(true);
      expect(buzz.state().active).toBe(false);
      system.deactivateDesktop();
      await Promise.resolve();
      expect(leads).toEqual(["wine-1", "buzz-1", "wine-1", null]);
      expect(wine.state().active).toBe(false);
      expect(buzz.state().active).toBe(false);
    } finally {
      system.dispose();
    }
  });

  test("a frame-only write cannot swallow the activation notification", async () => {
    const leads: Array<Window | null> = [];
    let system!: DesktopWindowSystem;
    system = new DesktopWindowSystem(new ManualUiScheduler(), {
      windowsChanged: () => leads.push(system.activeWindow()),
      windowOpened: () => {},
      windowClosing: () => {},
      windowClosed: () => {},
    });
    const first = fakeWindow({ app: "first" });
    const second = fakeWindow({ app: "second" });
    system.register(first.window);
    system.register(second.window);
    leads.length = 0;
    try {
      system.bringToFront(first.window);
      await Promise.resolve();
      leads.length = 0;

      system.bringToFront(second.window);
      // Guest focus can update the frame before the queued window-change edge.
      second.window.applyFrameState({ attention: true });
      await Promise.resolve();

      expect(leads).toEqual([second.window]);
    } finally {
      system.dispose();
    }
  });

  test("focusPrevious publishes the edge when no visible window remains", async () => {
    const leads: Array<Window | null> = [];
    let system!: DesktopWindowSystem;
    system = new DesktopWindowSystem(new ManualUiScheduler(), {
      windowsChanged: () => leads.push(system.activeWindow()),
      windowOpened: () => {},
      windowClosing: () => {},
      windowClosed: () => {},
    });
    const only = fakeWindow({ app: "only" });
    system.register(only.window);
    system.bringToFront(only.window);
    await Promise.resolve();
    leads.length = 0;
    try {
      // The animated minimize path changes state before focusPrevious, without
      // the plain minimize path's explicit registration.changed() call.
      only.window.applyFrameState({ minimized: true, active: false });
      system.removeFromActiveStack(only.window);
      system.focusPrevious();
      await Promise.resolve();

      expect(system.activeWindow()).toBeNull();
      expect(leads).toEqual([null]);
    } finally {
      system.dispose();
    }
  });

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

  test("an independently stacked owner remains below its owned window", () => {
    const system = new DesktopWindowSystem(new ManualUiScheduler(), callbacks().value);
    const owner = fakeWindow({ app: "guest", group: "guest", independentStack: true });
    const dialog = fakeWindow({ app: "guest", group: "guest", independentStack: true });
    system.register(owner.window);
    system.register(dialog.window);
    system.setOwner(dialog.window, owner.window);
    try {
      system.bringToFront(dialog.window);
      system.bringToFront(owner.window);
      expect(owner.zIndex()).toBeLessThan(
        requireFixture(dialog.zIndex(), "activation.test.ts:281: expected dialog.zIndex()"),
      );
      expect(owner.state().active).toBe(true);
    } finally {
      system.dispose();
    }
  });

  // A press that keeps the focus (a calculator key, a toolbar button) or a
  // titlebar drag moves no native focus: activating another window must
  // take the keyboard from the one left behind, or the next key goes there.
  // A floating tool window and its owner share the keyboard.
  test("activation releases the keyboard focus of windows outside the new lead's owner tree", () => {
    const system = new DesktopWindowSystem(new ManualUiScheduler(), callbacks().value);
    const text = fakeWindow({ app: "text", left: 0 });
    const tools = fakeWindow({ app: "text", left: 220 });
    const calc = fakeWindow({ app: "calc", left: 440 });
    system.register(text.window);
    system.register(tools.window);
    system.register(calc.window);
    system.setOwner(tools.window, text.window);
    try {
      system.bringToFront(text.window);
      const before = { text: text.released(), tools: tools.released(), calc: calc.released() };
      // The owner's floating tool window: the owner keeps its focus.
      system.bringToFront(tools.window);
      expect(text.released()).toBe(before.text);
      expect(calc.released()).toBe(before.calc + 1);
      // Another app's window: the owner and its tool window both let go.
      system.bringToFront(calc.window);
      expect(text.released()).toBe(before.text + 1);
      expect(tools.released()).toBe(before.tools + 1);
      expect(calc.released()).toBe(before.calc + 1);
    } finally {
      system.dispose();
    }
  });

  // A tool window (a dock panel's float) is part of its owner, as a sheet
  // is: pressing it does not paint the owner inactive, and it is active
  // exactly while its owner is.
  test("an owned tool window shares its owner's active look", () => {
    const system = new DesktopWindowSystem(new ManualUiScheduler(), callbacks().value);
    const burst = fakeWindow({ app: "burst", left: 0 });
    const tools = fakeWindow({ app: "burst", left: 220 });
    const calc = fakeWindow({ app: "calc", left: 440 });
    system.register(burst.window);
    system.register(tools.window);
    system.register(calc.window);
    system.setOwner(tools.window, burst.window, { tool: true });
    try {
      system.bringToFront(burst.window);
      expect(burst.state().active).toBe(true);
      expect(tools.state().active).toBe(true);
      // A press in the tool window: the owner keeps its look.
      system.activateFromPress(tools.window, 1);
      expect(burst.state().active).toBe(true);
      expect(tools.state().active).toBe(true);
      // Another app's window: both go inactive, and come back together.
      system.bringToFront(calc.window);
      expect(burst.state().active).toBe(false);
      expect(tools.state().active).toBe(false);
      system.bringToFront(burst.window);
      expect(tools.state().active).toBe(true);
      expect(calc.state().active).toBe(false);
      system.deactivateDesktop();
      expect(burst.state().active).toBe(false);
      expect(tools.state().active).toBe(false);
    } finally {
      system.dispose();
    }
  });

  test("an owned window that is not a tool window still takes the active look", () => {
    const system = new DesktopWindowSystem(new ManualUiScheduler(), callbacks().value);
    const text = fakeWindow({ app: "text", left: 0 });
    const editor = fakeWindow({ app: "text", left: 220 });
    system.register(text.window);
    system.register(editor.window);
    system.setOwner(editor.window, text.window);
    try {
      system.bringToFront(text.window);
      system.bringToFront(editor.window);
      expect(text.state().active).toBe(false);
      expect(editor.state().active).toBe(true);
    } finally {
      system.dispose();
    }
  });

  test("activating a group member releases a sibling's focus and reselecting it restores its lead", () => {
    const system = new DesktopWindowSystem(new ManualUiScheduler(), callbacks().value);
    const lead = fakeWindow({ app: "cluster", group: "g", lead: true });
    const sibling = fakeWindow({ app: "cluster", group: "g", left: 220 });
    system.register(lead.window);
    system.register(sibling.window);
    try {
      system.bringToFront(sibling.window);
      const released = sibling.released();
      system.bringToFront(lead.window);
      expect(sibling.released()).toBe(released + 1);
      system.bringToFront(sibling.window);
      expect(sibling.selected).toEqual([true, false, true]);
      expect(sibling.fallbacks.at(-1)).toBe(lead.window);
    } finally {
      system.dispose();
    }
  });

  test("a group member restores its previously focused control when reselected", () => {
    const recording = recordingWindowEnvironment();
    const system = new DesktopWindowSystem(recording.scheduler, callbacks().value);
    const lead = new Window({ frame: { name: "lead", group: "g", groupLead: true } });
    const field = new Input();
    const member = new Window({ frame: { name: "member", group: "g" } }).child(field);
    recording.environment.mount(lead);
    recording.environment.mount(member);
    lead.configure({ app: "cluster" });
    member.configure({ app: "cluster" });
    lead.visible(true);
    member.visible(true);
    system.register(lead);
    system.register(member);
    try {
      system.bringToFront(member);
      recording.renderer.mounts[1].inputs.observeFocus({ id: field.id, focused: true });
      system.bringToFront(lead);
      expect(recording.renderer.focusRequests.at(-1)?.id).toBeNull();
      recording.renderer.mounts[1].inputs.observeFocus({ id: field.id, focused: false });
      recording.renderer.focusRequests.length = 0;
      system.bringToFront(member);
      recording.scheduler.advance(0);
      expect(recording.renderer.focusRequests.map((request) => request.id)).toEqual([field.id]);
    } finally {
      system.dispose();
      recording.environment.dispose();
    }
  });

  test("reaffirming the selected window releases focus held by a background window", () => {
    const system = new DesktopWindowSystem(new ManualUiScheduler(), callbacks().value);
    const selected = fakeWindow({ app: "front" });
    const background = fakeWindow({ app: "back", left: 220 });
    system.register(selected.window);
    system.register(background.window);
    try {
      system.bringToFront(selected.window);
      const released = background.released();
      system.bringToFront(selected.window);
      expect(background.released()).toBe(released + 1);
      expect(selected.selected).toEqual([true, true]);
    } finally {
      system.dispose();
    }
  });

  test("group activation raises an owner below the group and selects the activated member", () => {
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
    expect(owner.zIndex()).toBeLessThan(
      requireFixture(lead.zIndex(), "activation.test.ts:402: expected lead.zIndex()"),
    );
    expect(lead.zIndex()).toBeLessThan(
      requireFixture(sibling.zIndex(), "activation.test.ts:403: expected sibling.zIndex()"),
    );
    expect(lead.state().active).toBe(true);
    expect(sibling.state().active).toBe(true);
    expect(unrelated.state().active).toBe(false);
    expect(lead.selected).toEqual([]);
    expect(sibling.selected).toEqual([true]);
    expect(sibling.fallbacks).toEqual([lead.window]);
    system.dispose();
    scheduler.dispose();
  });

  test("reselecting a member restores a remounted group lead fallback", () => {
    const system = new DesktopWindowSystem(new ManualUiScheduler(), callbacks().value);
    const lead = fakeWindow({ app: "cluster", group: "g", lead: true });
    const member = fakeWindow({ app: "cluster", group: "g", left: 220 });
    const registration = system.register(lead.window);
    system.register(member.window);
    system.bringToFront(member.window);
    registration.unregister();
    system.register(lead.window);
    system.bringToFront(member.window);
    expect(member.fallbacks.filter(Boolean)).toEqual([lead.window, lead.window]);
    system.dispose();
  });

  test("a pointer press records whether it selected a different input member", () => {
    const system = new DesktopWindowSystem(new ManualUiScheduler(), callbacks().value);
    const lead = fakeWindow({ app: "cluster", group: "g", lead: true });
    const member = fakeWindow({ app: "cluster", group: "g", left: 220 });
    system.register(lead.window);
    system.register(member.window);
    system.bringToFront(lead.window);
    system.activateFromPress(member.window, 7);
    system.activateFromPress(member.window, 7);
    expect(member.pressActivations).toEqual([
      { pointerId: 7, activated: true },
      { pointerId: 7, activated: false },
    ]);
    system.dispose();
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
      windowClosing: () => {},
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

    expect(() => {
      registration.unregister();
    }).toThrow("input cleanup failed");
    expect(system.windows()).toEqual([]);
    expect(system.activeWindow()).toBeNull();
    expect(system.registration(target.window)).toBeNull();
    expect(registration.current()).toBe(false);
    expect(scheduler.pending).toBe(0);
    expect(terminal).toBe(1);

    scheduler.advance(20);
    expect(delayed).toBe(0);
    expect(() => {
      registration.unregister();
    }).not.toThrow();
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

    expect(() => {
      system.focusPrevious();
    }).not.toThrow();
    expect(fallback.state().active).toBe(true);
    system.dispose();
    scheduler.dispose();
  });

  test("a synchronous reopen cancels physical close before its await continuation", async () => {
    const scheduler = new ManualUiScheduler();
    const system = new DesktopWindowSystem(scheduler, callbacks().value);
    const target = fakeWindow({ app: "probe" });
    system.register(target.window);

    const closing = system.close(target.window);
    system.show(target.window, { bringToFront: false });

    expect(await closing).toBe(false);
    expect(target.window.lifecycle).toBe("mounted");
    expect(system.windows()).toEqual([target.window]);
    system.dispose();
    scheduler.dispose();
  });

  test("a disposal callback that reopens a later group member preserves it", async () => {
    const scheduler = new ManualUiScheduler();
    const system = new DesktopWindowSystem(scheduler, callbacks().value);
    const lead = fakeWindow({ app: "group", group: "g", lead: true });
    const later = fakeWindow({ app: "group", group: "g", left: 240 });
    const leadRegistration = system.register(lead.window);
    const laterRegistration = system.register(later.window);
    lead.hooks.dispose = () => {
      leadRegistration.unregister();
      system.show(later.window, { bringToFront: false });
    };
    later.hooks.dispose = () => {
      laterRegistration.unregister();
    };

    expect(await system.close(lead.window)).toBe(false);
    expect(lead.window.lifecycle).toBe("disposed");
    expect(later.window.lifecycle).toBe("mounted");
    expect(system.windows()).toEqual([later.window]);
    system.dispose();
    scheduler.dispose();
  });

  test("semantic close prompts cancel before the accepted-close callback", async () => {
    const scheduler = new ManualUiScheduler();
    const target = fakeWindow({ app: "prompt" });
    let accepted = 0;
    const system = new DesktopWindowSystem(scheduler, {
      ...callbacks().value,
      windowClosing: () => accepted++,
    });
    const registration = system.register(target.window);
    target.hooks.dispose = () => {
      registration.unregister();
    };
    setWindowClosePrompt(target.window, () => fixturePromise(() => false));

    expect(await system.close(target.window)).toBe(false);
    expect(accepted).toBe(0);
    expect(target.window.lifecycle).toBe("mounted");

    setWindowClosePrompt(target.window, () => fixturePromise(() => true));
    expect(await system.close(target.window)).toBe(true);
    expect(accepted).toBe(1);
    expect(target.window.lifecycle).toBe("disposed");
    clearWindowPolicyState(target.window);
    system.dispose();
    scheduler.dispose();
  });
});

test("taskbar minimize retains registration and process without emitting hidden-close settlement", () => {
  const scheduler = new ManualUiScheduler();
  const events = callbacks();
  const system = new DesktopWindowSystem(scheduler, events.value);
  const a = fakeWindow({ app: "a" });
  const b = fakeWindow({ app: "b" });
  system.register(a.window);
  system.register(b.window);
  system.bringToFront(a.window);
  system.bringToFront(b.window);
  system.minimize(b.window);
  scheduler.advance(1000);
  expect(b.window.frameState()).toMatchObject({ minimized: true, closed: false, active: false });
  expect(a.window.frameState().active).toBe(true);
  expect(system.windows()).toHaveLength(2);
  expect(events.closed).toEqual([]);
  system.show(b.window);
  expect(b.window.frameState()).toMatchObject({ minimized: false, closed: false, active: true });
  system.dispose();
  scheduler.dispose();
});

test("a window that is closing is not activated as another goes: its close goes on", () => {
  const scheduler = new ManualUiScheduler();
  const system = new DesktopWindowSystem(scheduler, callbacks().value);
  const a = fakeWindow({ app: "a" });
  const b = fakeWindow({ app: "b" });
  system.register(a.window);
  const other = system.register(b.window);
  const closing = system.prepareDetach(a.window);
  expect(closing?.current()).toBe(true);
  other.unregister();
  system.focusPrevious();
  expect(a.window.frameState()).toMatchObject({ closed: true, active: false });
  expect(closing?.current()).toBe(true);
  system.dispose();
  scheduler.dispose();
});

test("a closing window the OS gives the keyboard to is not raised, and its close goes on", () => {
  const scheduler = new ManualUiScheduler();
  const system = new DesktopWindowSystem(scheduler, callbacks().value);
  const a = fakeWindow({ app: "a" });
  system.register(a.window);
  const closing = system.prepareDetach(a.window);
  expect(system.bringToFront(a.window)).toBeNull();
  expect(a.window.frameState()).toMatchObject({ closed: true, active: false });
  expect(closing?.current()).toBe(true);
  system.dispose();
  scheduler.dispose();
});
