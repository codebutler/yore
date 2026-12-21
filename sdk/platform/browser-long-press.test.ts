import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { installLongPressContextMenu } from "./browser-long-press.ts";

class FakePointerEvent extends Event {
  readonly clientX: number;
  readonly clientY: number;
  readonly pointerId: number;
  readonly pointerType: string;
  readonly button: number;
  readonly #path: EventTarget[];

  constructor(
    type: string,
    init: {
      bubbles?: boolean;
      cancelable?: boolean;
      composed?: boolean;
      clientX?: number;
      clientY?: number;
      pointerId?: number;
      pointerType?: string;
      button?: number;
      path?: EventTarget[];
    } = {},
  ) {
    super(type, {
      bubbles: init.bubbles ?? false,
      cancelable: init.cancelable ?? false,
      composed: init.composed ?? false,
    });
    this.clientX = init.clientX ?? 0;
    this.clientY = init.clientY ?? 0;
    this.pointerId = init.pointerId ?? 1;
    this.pointerType = init.pointerType ?? "touch";
    this.button = init.button ?? 0;
    this.#path = init.path ?? [];
  }

  override composedPath(): EventTarget[] {
    return this.#path.length ? this.#path : super.composedPath();
  }
}

const previousDocument = globalThis.document;
const previousPointerEvent = globalThis.PointerEvent;
let doc: EventTarget;

beforeEach(() => {
  doc = new EventTarget();
  globalThis.document = doc as unknown as Document;
  globalThis.PointerEvent = FakePointerEvent as unknown as typeof PointerEvent;
});

afterEach(() => {
  globalThis.document = previousDocument;
  globalThis.PointerEvent = previousPointerEvent;
});

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("installLongPressContextMenu", () => {
  test("targets composedPath()[0] inside ShadowRoots and dispatches composed contextmenu", async () => {
    const dispose = installLongPressContextMenu(20, 8, 80);
    const shadowInner = new EventTarget();
    const shadowHost = new EventTarget();
    const received: FakePointerEvent[] = [];
    shadowInner.addEventListener("contextmenu", (event) => {
      received.push(event as FakePointerEvent);
    });
    try {
      const down = new FakePointerEvent("pointerdown", {
        clientX: 120,
        clientY: 240,
        pointerId: 7,
        pointerType: "touch",
        button: 0,
        path: [shadowInner, shadowHost, doc],
      });
      doc.dispatchEvent(down);
      await wait(35);
      expect(received).toHaveLength(1);
      expect(received[0]?.composed).toBe(true);
      expect(received[0]?.bubbles).toBe(true);
      expect(received[0]?.clientX).toBe(120);
      expect(received[0]?.clientY).toBe(240);
      expect(received[0]?.button).toBe(2);
    } finally {
      dispose();
    }
  });

  test("suppresses trailing click and prevents pointerup click synthesis after long-press", async () => {
    const dispose = installLongPressContextMenu(20, 8, 120);
    const icon = new EventTarget();
    let contextMenuFired = 0;
    let clickReachedTarget = 0;
    icon.addEventListener("contextmenu", () => {
      contextMenuFired++;
    });
    // Register capture listener after installLongPressContextMenu to confirm
    // stopImmediatePropagation() blocks trailing click delivery.
    doc.addEventListener(
      "click",
      () => {
        clickReachedTarget++;
      },
      true,
    );
    try {
      doc.dispatchEvent(
        new FakePointerEvent("pointerdown", {
          clientX: 40,
          clientY: 80,
          pointerId: 3,
          pointerType: "touch",
          path: [icon, doc],
        }),
      );
      await wait(35);
      expect(contextMenuFired).toBe(1);

      const up = new FakePointerEvent("pointerup", {
        cancelable: true,
        pointerId: 3,
        pointerType: "touch",
        path: [icon, doc],
      });
      doc.dispatchEvent(up);
      expect(up.defaultPrevented).toBe(true);

      const trailingClick = new Event("click", { bubbles: true, cancelable: true });
      doc.dispatchEvent(trailingClick);
      expect(trailingClick.defaultPrevented).toBe(true);
      expect(clickReachedTarget).toBe(0);

      // Suppression is one-shot: a later click is not swallowed.
      const nextClick = new Event("click", { bubbles: true, cancelable: true });
      doc.dispatchEvent(nextClick);
      expect(nextClick.defaultPrevented).toBe(false);
      expect(clickReachedTarget).toBe(1);
    } finally {
      dispose();
    }
  });

  test("clears click suppression immediately on the next pointerdown so menu taps work", async () => {
    const dispose = installLongPressContextMenu(20, 8, 250);
    const icon = new EventTarget();
    const menuItem = new EventTarget();
    let menuClicks = 0;
    doc.addEventListener(
      "click",
      () => {
        menuClicks++;
      },
      true,
    );
    try {
      doc.dispatchEvent(
        new FakePointerEvent("pointerdown", {
          pointerId: 1,
          pointerType: "touch",
          path: [icon, doc],
        }),
      );
      await wait(35);
      // Finger lifts without browser synthesizing a click.
      doc.dispatchEvent(
        new FakePointerEvent("pointerup", {
          cancelable: true,
          pointerId: 1,
          pointerType: "touch",
          path: [icon, doc],
        }),
      );
      // Immediately tap a menu item before suppressClickMs expires.
      doc.dispatchEvent(
        new FakePointerEvent("pointerdown", {
          pointerId: 2,
          pointerType: "touch",
          path: [menuItem, doc],
        }),
      );
      doc.dispatchEvent(
        new FakePointerEvent("pointerup", {
          cancelable: true,
          pointerId: 2,
          pointerType: "touch",
          path: [menuItem, doc],
        }),
      );
      const click = new Event("click", { bubbles: true, cancelable: true });
      doc.dispatchEvent(click);
      expect(click.defaultPrevented).toBe(false);
      expect(menuClicks).toBe(1);
    } finally {
      dispose();
    }
  });

  test("cancels long-press if pointer moves past tolerance without suppressing later clicks", async () => {
    const dispose = installLongPressContextMenu(20, 8, 120);
    const icon = new EventTarget();
    let contextMenuFired = 0;
    let clicks = 0;
    icon.addEventListener("contextmenu", () => {
      contextMenuFired++;
    });
    doc.addEventListener("click", () => {
      clicks++;
    });
    try {
      doc.dispatchEvent(
        new FakePointerEvent("pointerdown", {
          clientX: 10,
          clientY: 10,
          pointerId: 9,
          pointerType: "touch",
          path: [icon, doc],
        }),
      );
      doc.dispatchEvent(
        new FakePointerEvent("pointermove", {
          clientX: 10,
          clientY: 30,
          pointerId: 9,
          pointerType: "touch",
        }),
      );
      await wait(35);
      expect(contextMenuFired).toBe(0);
      const click = new Event("click", { bubbles: true, cancelable: true });
      doc.dispatchEvent(click);
      expect(click.defaultPrevented).toBe(false);
      expect(clicks).toBe(1);
    } finally {
      dispose();
    }
  });
});
