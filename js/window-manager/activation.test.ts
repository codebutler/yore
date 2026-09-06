import { describe, expect, test } from "bun:test";
import { windowHandle } from "../../sdk/platform/window.ts";
import { applyWindowFrameOwner } from "../../sdk/platform/renderer/window-frame-renderer.ts";

class FakeMutationObserver {
  observe(): void {}
  disconnect(): void {}
}

class FakeCanvasElement {}

type FakeElement = {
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

function fakeElement(options: { app: string; group?: string; left?: number }): FakeElement {
  const attrs = new Set(["yore-window"]);
  if (options.group) attrs.add("group");
  const classes = new Set<string>();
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
    attrs,
    classList: {
      contains: (name) => classes.has(name),
      toggle: (name, force) => {
        const next = force === undefined ? !classes.has(name) : force;
        if (next) classes.add(name);
        else classes.delete(name);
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
    setAttribute: (name) => attrs.add(name),
    removeAttribute: (name) => attrs.delete(name),
    getBoundingClientRect: () => ({ width: 200, height: 100 }),
  };
  return element;
}

const windows = await import("./index.ts");

function mount(...elements: FakeElement[]) {
  const handles = elements.map((element) => windowHandle(element));
  for (const handle of handles) windows.registerWindow(handle);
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
      expect(first.classList.contains("active")).toBe(false);
      expect(second.classList.contains("active")).toBe(true);
      expect(windows.activeWindowHandle()).toBe(secondHandle);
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
      expect(owner.classList.contains("active")).toBe(false);
      expect(modal.classList.contains("active")).toBe(true);
      expect(unrelated.classList.contains("active")).toBe(false);
      expect(Number(owner.style.zIndex)).toBeLessThan(Number(modal.style.zIndex));

      windows.bringToFront(ownerHandle);
      expect(owner.classList.contains("active")).toBe(true);
      expect(modal.classList.contains("active")).toBe(false);
      expect(Number(owner.style.zIndex)).toBeLessThan(Number(modal.style.zIndex));
    } finally {
      unmount();
    }
  });
});
