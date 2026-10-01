import { describe, expect, test } from "bun:test";
import { windowHandle } from "../../../platform/window.ts";
import { applyWindowFrameOwner } from "../../../platform/renderer/window-frame-renderer.ts";
import { frameStateFor, registerSemanticWindow } from "./semantic-window.ts";
import { showSingleWindow } from "../../windows.ts";
import type { Window } from "../../../gui/toolkit.ts";
import { windowSystem } from "../../../gui/internal/widgets/window.ts";

class FakeMutationObserver {
  readonly #callback: () => void;
  #target: FakeElement | null = null;
  constructor(callback: () => void) {
    this.#callback = callback;
  }
  observe(target: FakeElement): void {
    this.#target = target;
    target.observers.add(this.#callback);
  }
  disconnect(): void {
    this.#target?.observers.delete(this.#callback);
    this.#target = null;
  }
}

class FakeCanvasElement {}

type FakeElement = {
  observers: Set<() => void>;
  attrs: Set<string>;
  classList: {
    contains(name: string): boolean;
    toggle(name: string, force?: boolean): boolean;
  };
  dataset: Record<string, string>;
  parentElement: null;
  style: Record<string, string>;
  getAttribute(name: string): string | null;
  hasAttribute(name: string): boolean;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  getBoundingClientRect(): { width: number; height: number };
};

function fakeElement(options: {
  app: string;
  group?: string;
  groupLead?: boolean;
  left?: number;
}): FakeElement {
  const attrs = new Set(["yore-window"]);
  if (options.group) attrs.add("group");
  if (options.groupLead) attrs.add("group-lead");
  const classes = new Set<string>();
  const observers = new Set<() => void>();
  const changed = () => {
    for (const observer of observers) observer();
  };
  const style: Record<string, string> = {
    left: `${options.left ?? 0}px`,
    top: "0px",
    width: "200px",
    height: "100px",
    zIndex: "0",
  };
  const cssStyle = {
    ...style,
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
  const element: FakeElement = {
    observers,
    attrs,
    classList: {
      contains: (name) => classes.has(name),
      toggle: (name, force) => {
        const next = force === undefined ? !classes.has(name) : force;
        if (next) classes.add(name);
        else classes.delete(name);
        changed();
        return next;
      },
    },
    dataset: {},
    parentElement: null,
    style: cssStyle,
    getAttribute: (name) => {
      if (name === "app") return options.app;
      if (name === "group") return options.group ?? null;
      return attrs.has(name) ? "" : null;
    },
    hasAttribute: (name) => attrs.has(name),
    setAttribute: (name) => {
      attrs.add(name);
      changed();
    },
    removeAttribute: (name) => {
      attrs.delete(name);
      changed();
    },
    getBoundingClientRect: () => ({ width: 200, height: 100 }),
  };
  return element;
}

const windows = await import("./index.ts");

function mount(...elements: FakeElement[]) {
  const handles = elements.map((element) => windowHandle(element));
  for (const handle of handles) {
    let revision = 0;
    let state = {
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
      handle,
    );
    windows.registerWindow(handle);
  }
  return handles;
}

function unmount() {
  for (const handle of windows.listWindowHandles()) windows.unregisterWindow(handle);
}

describe("window activation policy", () => {
  Object.assign(globalThis, {
    HTMLCanvasElement: FakeCanvasElement,
    MutationObserver: FakeMutationObserver,
  });

  test("activating one window deactivates every other window", () => {
    const first = fakeElement({ app: "first" });
    const second = fakeElement({ app: "second", left: 300 });
    const [firstHandle, secondHandle] = mount(first, second);
    try {
      windows.bringToFront(firstHandle);
      windows.bringToFront(secondHandle);
      expect(frameStateFor(firstHandle).active).toBe(false);
      expect(frameStateFor(secondHandle).active).toBe(true);
      expect(windows.activeWindowHandle()).toBe(secondHandle);
    } finally {
      unmount();
    }
  });

  test("activating a window raises it above the previous front window", () => {
    const first = fakeElement({ app: "first" });
    const second = fakeElement({ app: "second", left: 300 });
    const [firstHandle, secondHandle] = mount(first, second);
    try {
      windows.bringToFront(firstHandle);
      const firstZ = Number(first.style.zIndex);
      windows.bringToFront(secondHandle);
      expect(Number(second.style.zIndex)).toBeGreaterThan(firstZ);
      windows.bringToFront(firstHandle);
      expect(Number(first.style.zIndex)).toBeGreaterThan(Number(second.style.zIndex));
    } finally {
      unmount();
    }
  });

  test("showSingleWindow stops cleanly when activation disposes its window", () => {
    const element = fakeElement({ app: "disposed-during-activation" });
    const [handle] = mount(element);
    let revision = 0;
    let state = { ...frameStateFor(handle), active: false };
    registerSemanticWindow(
      {
        frameState: () => state,
        applyFrameState: (patch: Partial<typeof state>) => {
          state = { ...state, ...patch };
          const accepted = ++revision;
          if (patch.active === true) windows.unregisterWindow(handle);
          return { state, revision: accepted, current: () => accepted === revision };
        },
        selectInputLead: () => {},
      } as Window,
      handle,
    );

    expect(() => showSingleWindow(handle)).not.toThrow();
    expect(windows.listWindowHandles()).not.toContain(handle);
    unmount();
  });

  test("focusPrevious skips an unregistered active handle before reading disposed state", () => {
    const stale = fakeElement({ app: "stale" });
    const fallback = fakeElement({ app: "fallback", left: 300 });
    const [staleHandle, fallbackHandle] = mount(stale, fallback);
    try {
      windows.bringToFront(staleHandle);
      windows.unregisterWindow(staleHandle);
      registerSemanticWindow(
        {
          frameState: () => {
            throw new Error("disposed state must not be read");
          },
        } as Window,
        staleHandle,
      );

      expect(() => windows.focusPrevious()).not.toThrow();
      expect(frameStateFor(fallbackHandle).active).toBe(true);
    } finally {
      unmount();
    }
  });

  test("owned modal raises its owner below and stays the only active window", () => {
    const owner = fakeElement({ app: "owner" });
    const modal = fakeElement({ app: "modal", left: 20 });
    const unrelated = fakeElement({ app: "other", left: 300 });
    const [ownerHandle, modalHandle, unrelatedHandle] = mount(owner, modal, unrelated);
    try {
      applyWindowFrameOwner(modal, owner);
      windows.bringToFront(unrelatedHandle);
      windows.bringToFront(modalHandle);
      expect(frameStateFor(ownerHandle).active).toBe(false);
      expect(frameStateFor(modalHandle).active).toBe(true);
      expect(frameStateFor(unrelatedHandle).active).toBe(false);
      expect(Number(owner.style.zIndex)).toBeLessThan(Number(modal.style.zIndex));

      windows.bringToFront(ownerHandle);
      expect(frameStateFor(ownerHandle).active).toBe(true);
      expect(frameStateFor(modalHandle).active).toBe(false);
      expect(Number(owner.style.zIndex)).toBeLessThan(Number(modal.style.zIndex));
    } finally {
      unmount();
    }
  });

  test("an owned window in an independently stacked group stays above its owner", () => {
    // Wine puts every guest window of a program in one group with independent
    // stacking; a modal dialog owned by the main window must not be covered
    // when the main window is clicked.
    const owner = fakeElement({ app: "wine", group: "wine-1", groupLead: true });
    const dialog = fakeElement({ app: "wine", group: "wine-1", left: 20 });
    owner.setAttribute("independent-stack", "");
    dialog.setAttribute("independent-stack", "");
    const [ownerHandle, dialogHandle] = mount(owner, dialog);
    try {
      applyWindowFrameOwner(dialog, owner);
      windows.bringToFront(dialogHandle);
      windows.bringToFront(ownerHandle);
      expect(frameStateFor(ownerHandle).active).toBe(true);
      expect(Number(owner.style.zIndex)).toBeLessThan(Number(dialog.style.zIndex));
    } finally {
      unmount();
    }
  });

  test("a reentrant activation supersedes the entire older raise operation", () => {
    const first = fakeElement({ app: "first" });
    const second = fakeElement({ app: "second", left: 300 });
    const third = fakeElement({ app: "third", left: 600 });
    const [firstHandle, secondHandle, thirdHandle] = mount(first, second, third);
    try {
      windows.bringToFront(firstHandle);
      let revision = 0;
      let state = { ...frameStateFor(firstHandle) };
      registerSemanticWindow(
        {
          frameState: () => state,
          applyFrameState: (patch: Partial<typeof state>) => {
            state = { ...state, ...patch };
            const accepted = ++revision;
            if (patch.active === false) windows.bringToFront(thirdHandle);
            return { state, revision: accepted, current: () => accepted === revision };
          },
          selectInputLead: () => {},
        } as Window,
        firstHandle,
      );

      windows.bringToFront(secondHandle);

      expect(frameStateFor(secondHandle).active).toBe(false);
      expect(frameStateFor(thirdHandle).active).toBe(true);
      expect(windows.activeWindowHandle()).toBe(thirdHandle);
    } finally {
      unmount();
    }
  });

  test("a direct accepted revision supersedes an older deactivation receipt", () => {
    const first = fakeElement({ app: "first" });
    const second = fakeElement({ app: "second", left: 300 });
    const [firstHandle, secondHandle] = mount(first, second);
    const selected: boolean[] = [];
    let revision = 0;
    let state = { ...frameStateFor(firstHandle) };
    registerSemanticWindow(
      {
        frameState: () => state,
        applyFrameState: (patch: Partial<typeof state>) => {
          state = { ...state, ...patch };
          const accepted = ++revision;
          if (patch.active === false) {
            state = { ...state, attention: true };
            revision++;
          }
          return { state, revision: accepted, current: () => accepted === revision };
        },
        selectInputLead: (value: boolean) => selected.push(value),
      } as Window,
      firstHandle,
    );
    try {
      windows.bringToFront(firstHandle);
      windows.bringToFront(secondHandle);
      expect(frameStateFor(secondHandle).active).toBe(false);
      expect(frameStateFor(firstHandle)).toMatchObject({ active: false, attention: true });
      expect(selected).toEqual([true]);
    } finally {
      unmount();
    }
  });

  test("a later group callback cannot select a superseded requested lead", () => {
    const lead = fakeElement({ app: "group", group: "group", groupLead: true });
    const sibling = fakeElement({ app: "group", group: "group", left: 220 });
    const [leadHandle, siblingHandle] = mount(lead, sibling);
    const selected: boolean[] = [];
    let leadRevision = 0;
    let leadState = { ...frameStateFor(leadHandle) };
    const leadSemantic = {
      frameState: () => leadState,
      applyFrameState: (patch: Partial<typeof leadState>) => {
        leadState = { ...leadState, ...patch };
        const accepted = ++leadRevision;
        return { state: leadState, revision: accepted, current: () => accepted === leadRevision };
      },
      selectInputLead: (value: boolean) => selected.push(value),
    } as Window;
    let siblingRevision = 0;
    let siblingState = { ...frameStateFor(siblingHandle) };
    const siblingSemantic = {
      frameState: () => siblingState,
      applyFrameState: (patch: Partial<typeof siblingState>) => {
        siblingState = { ...siblingState, ...patch };
        const accepted = ++siblingRevision;
        if (patch.active === true)
          windowSystem(leadSemantic).applyFrameState({ active: false, visible: false });
        return {
          state: siblingState,
          revision: accepted,
          current: () => accepted === siblingRevision,
        };
      },
      selectInputLead: () => {},
    } as Window;
    registerSemanticWindow(leadSemantic, leadHandle);
    registerSemanticWindow(siblingSemantic, siblingHandle);
    try {
      windows.bringToFront(leadHandle);
      expect(frameStateFor(leadHandle)).toMatchObject({ active: false, visible: false });
      expect(selected).toEqual([]);
    } finally {
      unmount();
    }
  });

  test("a grouped sibling selects the semantic cluster lead exactly once", () => {
    const lead = fakeElement({ app: "amp", group: "amp", groupLead: true });
    const sibling = fakeElement({ app: "amp", group: "amp", left: 220 });
    const other = fakeElement({ app: "other", left: 500 });
    const [leadHandle, siblingHandle, otherHandle] = mount(lead, sibling, other);
    const selected: string[] = [];
    const semantic = (name: string) => {
      let revision = 0;
      let state = { ...frameStateFor(leadHandle), active: false };
      return {
        frameState: () => state,
        applyFrameState(patch: Partial<typeof state>) {
          state = { ...state, ...patch };
          const accepted = ++revision;
          return { state, revision: accepted, current: () => accepted === revision };
        },
        selectInputLead(value: boolean) {
          selected.push(`${name}:${value}`);
        },
      } as Window;
    };
    const leadSemantic = semantic("lead");
    const siblingSemantic = semantic("sibling");
    const otherSemantic = semantic("other");
    registerSemanticWindow(leadSemantic, leadHandle);
    registerSemanticWindow(siblingSemantic, siblingHandle);
    registerSemanticWindow(otherSemantic, otherHandle);
    try {
      windows.bringToFront(siblingHandle);
      windows.bringToFront(leadHandle);
      windows.bringToFront(otherHandle);
      const semanticSelections = [...selected];
      windowSystem(otherSemantic).applyFrameState({ active: false });
      other.classList.toggle("active", false);
      windowSystem(otherSemantic).applyFrameState({ active: true });
      other.classList.toggle("active", true);
      expect(selected).toEqual(semanticSelections);
      expect(selected).toEqual(["lead:true", "lead:false", "other:true"]);
    } finally {
      unmount();
    }
  });
});
