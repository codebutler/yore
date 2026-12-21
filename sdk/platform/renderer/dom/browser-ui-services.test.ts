import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createBrowserUiServices } from "./browser-ui-services.ts";
import type { KeyboardRegistrationPort } from "../../keyboard.ts";
import { bindPreferences } from "../../preferences.ts";
import { themePalette } from "../../theme-palette.ts";

class FakeResizeObserver {
  observe() {}
  disconnect() {}
}

class FakeMediaQueryList extends EventTarget {
  readonly matches: boolean;
  constructor(matches: boolean) {
    super();
    this.matches = matches;
  }
}

const previousResizeObserver = globalThis.ResizeObserver;
const previousMutationObserver = globalThis.MutationObserver;
let releasePreferences: (() => void) | null = null;

beforeEach(() => {
  globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver;
  globalThis.MutationObserver = class {
    observe() {}
    disconnect() {}
  } as unknown as typeof MutationObserver;
  releasePreferences = bindPreferences({
    read: () => ({
      palette: themePalette("light"),
      colorScheme: "light",
      reducedMotion: false,
      accent: "blue",
    }),
    subscribe: () => () => {},
  });
});

afterEach(() => {
  releasePreferences?.();
  releasePreferences = null;
  globalThis.ResizeObserver = previousResizeObserver;
  globalThis.MutationObserver = previousMutationObserver;
});

function createHarness(options: {
  innerWidth?: number;
  innerHeight?: number;
  visualWidth?: number;
  visualHeight?: number;
  visualScale?: number;
  visualOffsetTop?: number;
  search?: string;
  mobileMode?: string | null;
  coarse?: boolean;
  anyCoarse?: boolean;
  activeElement?: Element | null;
}) {
  const visualViewport = Object.assign(new EventTarget(), {
    width: options.visualWidth ?? options.innerWidth ?? 390,
    height: options.visualHeight ?? options.innerHeight ?? 844,
    scale: options.visualScale ?? 1,
    offsetTop: options.visualOffsetTop ?? 0,
  });
  const frames: Array<(time: number) => void> = [];
  const doc = Object.assign(new EventTarget(), {
    nodeType: 9,
    baseURI: "http://localhost:8000/",
    activeElement: options.activeElement ?? null,
    documentElement: {
      classList: { contains: () => false },
    },
    querySelectorAll: () => [],
  }) as unknown as Document & { activeElement: Element | null };
  const view = Object.assign(new EventTarget(), {
    innerWidth: options.innerWidth ?? 390,
    innerHeight: options.innerHeight ?? 844,
    devicePixelRatio: 2,
    visualViewport,
    location: { search: options.search ?? "" },
    localStorage: {
      getItem: (key: string) => (key === "mobileMode" ? (options.mobileMode ?? null) : null),
    },
    document: doc,
    matchMedia: (query: string) =>
      new FakeMediaQueryList(
        (query === "(pointer: coarse)" && Boolean(options.coarse)) ||
          (query === "(any-pointer: coarse)" && Boolean(options.anyCoarse)),
      ),
    requestAnimationFrame: (callback: (time: number) => void) => {
      frames.push(callback);
      return frames.length;
    },
    cancelAnimationFrame: (id: number) => {
      frames[id - 1] = () => {};
    },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    performance: globalThis.performance,
    queueMicrotask: globalThis.queueMicrotask.bind(globalThis),
  });
  const body = Object.assign(new EventTarget(), {
    ownerDocument: doc,
    clientWidth: options.innerWidth ?? 390,
    clientHeight: options.innerHeight ?? 844,
  }) as unknown as HTMLElement;
  Object.assign(doc, { defaultView: view, body });
  const keyboard: KeyboardRegistrationPort = {
    register: () => () => {},
  };
  const ui = createBrowserUiServices(body, {
    fonts: { ready: async () => {} },
    keyboard: { registrations: keyboard, dispose: () => {} },
  });
  return {
    ui,
    view,
    doc,
    visualViewport,
    flushFrames: () => {
      for (const frame of frames.splice(0)) frame(16);
    },
  };
}

describe("createBrowserUiServices", () => {
  test("reports visualViewport height shrink and notifies geometry subscribers on resize and scroll", () => {
    const { ui, visualViewport } = createHarness({
      innerWidth: 390,
      innerHeight: 844,
      visualWidth: 390,
      visualHeight: 844,
    });
    let notifications = 0;
    const off = ui.services.geometry.subscribe(() => {
      notifications++;
    });
    try {
      expect(ui.services.geometry.read()).toEqual({ width: 390, height: 844, scale: 2 });

      // Virtual keyboard opens: innerHeight stays 844 while visualViewport shrinks.
      visualViewport.height = 510;
      visualViewport.dispatchEvent(new Event("resize"));
      expect(notifications).toBe(1);
      expect(ui.services.geometry.read()).toEqual({ width: 390, height: 510, scale: 2 });

      visualViewport.offsetTop = 24;
      visualViewport.dispatchEvent(new Event("scroll"));
      expect(notifications).toBe(2);

      // Ignore pinch-zoomed visualViewport sizes and fall back to layout viewport.
      visualViewport.scale = 2;
      visualViewport.width = 195;
      visualViewport.height = 422;
      expect(ui.services.geometry.read()).toEqual({ width: 390, height: 844, scale: 2 });
    } finally {
      off();
      ui.dispose();
    }
    // Listeners are cleaned up after dispose.
    visualViewport.dispatchEvent(new Event("resize"));
    visualViewport.dispatchEvent(new Event("scroll"));
    expect(notifications).toBe(2);
  });

  test("scrolls a focused editable element inside a ShadowRoot into view when keyboard shrinks viewport", () => {
    const scrollCalls: unknown[] = [];
    const input = {
      tagName: "INPUT",
      isContentEditable: false,
      getBoundingClientRect: () => ({ top: 620, bottom: 660, height: 40 }),
      scrollIntoView: (options: unknown) => {
        scrollCalls.push(options);
      },
    } as unknown as Element;
    const host = {
      tagName: "DIV",
      shadowRoot: { activeElement: input },
    } as unknown as Element;
    const { ui, visualViewport, flushFrames } = createHarness({
      innerWidth: 390,
      innerHeight: 844,
      visualWidth: 390,
      visualHeight: 844,
      activeElement: host,
    });
    try {
      visualViewport.height = 500;
      visualViewport.dispatchEvent(new Event("resize"));
      flushFrames();
      expect(scrollCalls).toEqual([{ block: "nearest", inline: "nearest" }]);
    } finally {
      ui.dispose();
    }
  });

  test("unifies pointer.coarse() with ?mobile=1, localStorage.mobileMode, and any-pointer: coarse", () => {
    const mobileQuery = createHarness({ search: "?mobile=1" });
    const mobileStorage = createHarness({ mobileMode: "1" });
    const hybridTablet = createHarness({ anyCoarse: true });
    const desktop = createHarness({});
    try {
      expect(mobileQuery.ui.services.pointer?.coarse?.()).toBe(true);
      expect(mobileStorage.ui.services.pointer?.coarse?.()).toBe(true);
      expect(hybridTablet.ui.services.pointer?.coarse?.()).toBe(true);
      expect(desktop.ui.services.pointer?.coarse?.()).toBe(false);
    } finally {
      mobileQuery.ui.dispose();
      mobileStorage.ui.dispose();
      hybridTablet.ui.dispose();
      desktop.ui.dispose();
    }
  });
});
