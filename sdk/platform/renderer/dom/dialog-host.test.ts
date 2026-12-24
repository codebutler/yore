import { required as requireFixture } from "../../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { domInputOwner } from "./input-owner.ts";
import type { WindowHandle } from "./window.ts";
import { createModalHost, hostModal } from "./dialog-host.ts";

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
  readonly style: Record<string, string> = {};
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
  querySelector(selector: string): FakeElement | null {
    return this.children.find((child) => `.${child.className}` === selector) ?? null;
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
      if (value === undefined) Reflect.deleteProperty(globals, name);
      else globals[name] = value;
    }
  }
}

const nativeFrame = new FakeElement();
const frame = { _platformElement: () => nativeFrame } as unknown as WindowHandle;

test("hostModal blocks the page, reports a backdrop press, and gives everything back on close", () => {
  withModalDom(({ body, prior, cancelledFrames, closeTimers }) => {
    const capability = createModalHost();
    const host = requireFixture(
      body.children.at(-1),
      "dialog-host.test.ts:117: expected body.children.at(-1)",
    );
    let dismissals = 0;
    const backdrop = hostModal(frame, capability, { onDismiss: () => dismissals++ });
    expect(domInputOwner(host as unknown as Element)).toBe(nativeFrame);
    expect(prior.inert).toBe(true);
    expect(host.inert).toBe(false);
    backdrop.place({ left: 0, top: 0, width: 800, height: 600, zIndex: 801 });
    expect(requireFixture(host.children[0], "the backdrop").style).toMatchObject({
      width: "800px",
      height: "600px",
      zIndex: "801",
    });
    host.dispatchEvent(new Event("mousedown"));
    expect(dismissals).toBe(1);

    backdrop.close();
    expect(domInputOwner(host as unknown as Element)).toBe(host);
    expect(prior.inert).toBe(false);
    // Focus is the shared policy's to restore, not the backdrop's.
    expect(prior.focusCount).toBe(0);
    expect(cancelledFrames).toEqual([1]);
    // The backdrop fades out inline before the host is removed.
    expect(host.children[0].style.opacity).toBe("0");
    host.dispatchEvent(new Event("mousedown"));
    expect(dismissals).toBe(1);
    closeTimers[0]();
    expect(host.removed).toBe(true);
    expect(() => {
      backdrop.close();
    }).not.toThrow();
  });
});

test("hostModal disposal removes the host at once", () => {
  withModalDom(({ body, prior }) => {
    const capability = createModalHost();
    const host = requireFixture(
      body.children.at(-1),
      "dialog-host.test.ts:147: expected body.children.at(-1)",
    );
    const backdrop = hostModal(frame, capability, {});
    backdrop.dispose();
    expect(prior.inert).toBe(false);
    expect(host.removed).toBe(true);
  });
});

test("the DOM dialog host realizes backdrop and animation only", async () => {
  const source = await Bun.file(new URL("./dialog-host.ts", import.meta.url)).text();
  // Placement, the parent's move, z, Escape and focus are the shared policy's
  // (sdk/system/windows/internal/transient-window-presentation.ts).
  expect(source).not.toContain("sheetLayout(");
  expect(source).not.toContain("modalFrameLayout(");
  expect(source).not.toMatch(/setFrame\(\{\s*left/);
  expect(source).not.toContain('"Escape"');
  expect(source).not.toContain("keyboard.");
  expect(source).not.toContain("activeElement");
  expect(source).not.toContain("onViewportResize");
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

test("the sheet genie steps the shared motion on the mesh clock", async () => {
  const source = await Bun.file(new URL("./dialog-host.ts", import.meta.url)).text();
  const appear = source.slice(
    source.indexOf("const appear ="),
    source.indexOf("const performDismiss"),
  );
  const dismiss = source.slice(source.indexOf("const performDismiss"));
  for (const part of [appear, dismiss]) {
    expect(part).toMatch(/onFrame:\s*\(raw\)\s*=>\s*\{\s*motion\.step\(raw\);\s*\}/);
    expect(part).toMatch(/onBeforeFinish:\s*\(\)\s*=>\s*\{\s*motion\.step\(1\);\s*\}/);
    expect(part).toContain("motion.slide()");
  }
});
