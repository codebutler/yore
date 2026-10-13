import { domInputOwner } from "./input-owner.ts";
import { expect, test } from "bun:test";
import type { KeyHandler, KeyInput } from "../../keyboard.ts";
import type { WindowHandle } from "./window.ts";
import {
  createModalHost,
  dialogPolicyState,
  hostModal,
  registerModalDismissKeyboard,
  type ModalKeyboardRegistration,
} from "./dialog-host.ts";

class FakeClassList {
  readonly values = new Set<string>();
  add(value: string): void {
    this.values.add(value);
  }
  contains(value: string): boolean {
    return this.values.has(value);
  }
}

class FakeElement extends EventTarget {
  readonly classList = new FakeClassList();
  readonly children: FakeElement[] = [];
  className = "";
  inert = false;
  isConnected = true;
  focusCount = 0;
  removed = false;
  parent: FakeElement | null = null;

  append(...children: FakeElement[]): void {
    for (const child of children) {
      child.parent = this;
      this.children.push(child);
    }
  }
  focus(): void {
    this.focusCount++;
  }
  remove(): void {
    this.removed = true;
    this.isConnected = false;
    if (this.parent) {
      const index = this.parent.children.indexOf(this);
      if (index >= 0) this.parent.children.splice(index, 1);
      this.parent = null;
    }
  }
}

function withModalDom(
  run: (state: {
    body: FakeElement;
    prior: FakeElement;
    cancelledFrames: number[];
    closeTimers: Array<() => void>;
  }) => void,
): void {
  const globals = globalThis as unknown as Record<string, unknown>;
  const names = [
    "document",
    "Element",
    "HTMLElement",
    "CSSStyleSheet",
    "requestAnimationFrame",
    "cancelAnimationFrame",
    "setTimeout",
  ] as const;
  const previous = new Map(names.map((name) => [name, globals[name]]));
  const body = new FakeElement();
  const prior = new FakeElement();
  body.append(prior);
  const frames = new Map<number, FrameRequestCallback>();
  const cancelledFrames: number[] = [];
  const closeTimers: Array<() => void> = [];
  let nextFrame = 1;
  try {
    globals.document = {
      activeElement: prior,
      adoptedStyleSheets: [],
      body,
      createElement: () => new FakeElement(),
    };
    globals.Element = FakeElement;
    globals.HTMLElement = FakeElement;
    globals.CSSStyleSheet = class {
      replaceSync(): void {}
    };
    globals.requestAnimationFrame = (callback: FrameRequestCallback) => {
      const id = nextFrame++;
      frames.set(id, callback);
      return id;
    };
    globals.cancelAnimationFrame = (id: number) => {
      cancelledFrames.push(id);
      frames.delete(id);
    };
    globals.setTimeout = (callback: () => void) => {
      closeTimers.push(callback);
      return closeTimers.length;
    };
    run({ body, prior, cancelledFrames, closeTimers });
  } finally {
    for (const name of names) {
      const value = previous.get(name);
      if (value === undefined) delete globals[name];
      else globals[name] = value;
    }
  }
}

const nativeFrame = new FakeElement();
const frame = {
  _platformElement: () => nativeFrame,
  frame: () => ({ width: 200, height: 100 }),
  setFrame: () => {},
} as unknown as WindowHandle;

const key = (value: string): KeyInput => ({
  kind: "down",
  key: value,
  code: value,
  keyCode: value === "Escape" ? 27 : 13,
  location: 0,
  repeat: false,
  shift: false,
  alt: false,
  ctrl: false,
  meta: false,
  inText: false,
  composing: false,
  preventDefault() {},
  consume() {},
});

test("modal dismiss registration owns only its injected keyboard receipt", () => {
  let handler: KeyHandler | null = null;
  const calls: string[] = [];
  const keyboard: ModalKeyboardRegistration = {
    push: (name, value) => {
      calls.push(`register:${name}`);
      handler = value;
      return () => calls.push(`dispose:${name}`);
    },
  };
  const off = registerModalDismissKeyboard(keyboard, () => calls.push("dismiss"));

  expect(handler?.(key("Enter"))).toBe(false);
  expect(handler?.(key("Escape"))).toBe(true);
  off();

  expect(calls).toEqual(["register:modal-host", "dismiss", "dispose:modal-host"]);
});

test("hostModal rolls back inert state count host and pending frame when registration fails", () => {
  withModalDom(({ body, prior, cancelledFrames }) => {
    const capability = createModalHost();
    const host = body.children.at(-1)!;
    const keyboard: ModalKeyboardRegistration = {
      push: () => {
        throw new Error("keyboard unavailable");
      },
    };

    expect(() => hostModal(frame, capability, { keyboard })).toThrow("keyboard unavailable");
    expect(dialogPolicyState().modalPolicyCount).toBe(0);
    expect(prior.inert).toBe(false);
    expect(prior.focusCount).toBe(1);
    expect(cancelledFrames).toEqual([1]);
    expect(host.removed).toBe(true);
    expect(domInputOwner(host as unknown as Element)).toBe(host);
  });
});

test("hostModal teardown attempts every owned cleanup after keyboard disposal throws", () => {
  withModalDom(({ body, prior, cancelledFrames, closeTimers }) => {
    const capability = createModalHost();
    const host = body.children.at(-1)!;
    let dismissals = 0;
    let disposals = 0;
    const keyboard: ModalKeyboardRegistration = {
      push: () => () => {
        disposals++;
        throw new Error("keyboard disposal failed");
      },
    };
    const teardown = hostModal(frame, capability, {
      keyboard,
      onDismiss: () => dismissals++,
    });
    expect(domInputOwner(host as unknown as Element)).toBe(nativeFrame);
    host.dispatchEvent(new Event("mousedown"));

    expect(() => teardown()).toThrow("keyboard disposal failed");
    expect(disposals).toBe(1);
    expect(domInputOwner(host as unknown as Element)).toBe(host);
    expect(dialogPolicyState().modalPolicyCount).toBe(0);
    expect(prior.inert).toBe(false);
    expect(prior.focusCount).toBe(1);
    expect(cancelledFrames).toEqual([1]);
    expect(host.classList.contains("closing")).toBe(true);
    expect(closeTimers).toHaveLength(1);
    host.dispatchEvent(new Event("mousedown"));
    expect(dismissals).toBe(1);
    closeTimers[0]();
    expect(host.removed).toBe(true);
    expect(() => teardown()).not.toThrow();
    expect(disposals).toBe(1);
  });
});

test("modal Escape registration is supplied by the exact browser mount environment", async () => {
  const dialogHost = await Bun.file(new URL("./dialog-host.ts", import.meta.url)).text();
  const browserMounts = await Bun.file(new URL("./desktop-window-root.ts", import.meta.url)).text();

  expect(dialogHost).toContain("readonly keyboard: ModalKeyboardRegistration");
  expect(dialogHost).toContain("registerModalDismissKeyboard(options.keyboard");
  expect(dialogHost).not.toContain("pushKeyboardHandler");
  expect(browserMounts).toContain("keyboard: environment.services.keyboard");
});

test("sheet open holds composite alpha at 0 until the genie overlay is primed", async () => {
  const source = await Bun.file(new URL("./dialog-host.ts", import.meta.url)).text();
  expect(source).toContain('nativeFrame.style.setProperty("--yore-win-alpha", "0")');
  expect(source).toContain("setWindowHostAlpha(nativeFrame, 0)");
  expect(source).toContain("holdLiveHidden()");
  expect(source).not.toContain('nativeFrame.classList.remove("fade-in")');
  const appear = source.slice(source.indexOf("const appear ="));
  const primed = appear.slice(0, appear.indexOf("onFinish"));
  expect(primed).not.toContain("setWindowHostSkipped(nativeFrame, true)");
  expect(primed).not.toContain("setWindowHostAlpha(nativeFrame, 1)");
});

test("sheet genie drives the parent slide on the mesh clock", async () => {
  const source = await Bun.file(new URL("./dialog-host.ts", import.meta.url)).text();
  const appear = source.slice(
    source.indexOf("const appear ="),
    source.indexOf("const performDismiss"),
  );
  const dismiss = source.slice(source.indexOf("const performDismiss"));
  expect(appear).toContain("onFrame:");
  expect(appear).toContain("easeOutCubic(raw)");
  expect(appear).toContain("onBeforeFinish");
  expect(appear).toContain("genieOwnsSlide = true");
  expect(dismiss).toContain("onFrame:");
  expect(dismiss).toContain("easeInCubic(raw)");
  expect(dismiss).toContain("onBeforeFinish");
  const primed = appear.slice(appear.indexOf("onPrimed"), appear.indexOf("onFrame"));
  expect(primed).not.toContain("slideFrame");
  const dismissPrimed = dismiss.slice(dismiss.indexOf("onPrimed"), dismiss.indexOf("onFrame"));
  expect(dismissPrimed).not.toContain("slideFrame");
});

test("sheet parent close slide is the time-reverse of the open ease", async () => {
  const source = await Bun.file(new URL("./dialog-host.ts", import.meta.url)).text();
  expect(source).toContain("function easeOutCubic");
  expect(source).toContain("function easeInCubic");
  const openSlide = source.slice(
    source.indexOf("const startParentSlide"),
    source.indexOf("const appear ="),
  );
  const dismiss = source.slice(source.indexOf("const performDismiss"));
  expect(openSlide).toContain("slideFrame(parent");
  expect(openSlide).not.toContain("easeInCubic");
  expect(dismiss).toContain("easeInCubic");
  const easeOutCubic = (t: number) => 1 - (1 - t) ** 3;
  const easeInCubic = (t: number) => t * t * t;
  for (const t of [0, 0.25, 0.5, 0.75, 1]) {
    expect(easeInCubic(t)).toBeCloseTo(1 - easeOutCubic(1 - t));
  }
});

test("sheet pin loop only writes frame geometry when the glue actually moved", async () => {
  const source = await Bun.file(new URL("./dialog-host.ts", import.meta.url)).text();
  const pin = source.slice(source.indexOf("const pin = () => {"), source.indexOf("pin();"));
  // setFrame requests a host paint unconditionally; an unguarded write per
  // animation frame kept the sheet, its parent and the screen composite
  // repainting for as long as the sheet was open.
  expect(pin).toContain("if (changed) {");
  expect(pin).toContain("frame.setFrame({ left, top });");
  expect(pin).not.toContain("frame.setFrame({ left, top, zIndex });");
  expect(pin.indexOf("if (changed) {")).toBeLessThan(pin.indexOf("frame.setFrame({ left, top });"));
  expect(pin.indexOf("if (changed) {")).toBeLessThan(pin.indexOf("dim.style.left ="));
});
