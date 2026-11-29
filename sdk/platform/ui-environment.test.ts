import { TestWidgetNode } from "../gui/internal/test-widget-node.ts";
import { fixturePromise } from "../std/testing/promise.ts";
import { expect, test } from "bun:test";
import { RecordingRenderer } from "../gui/widget-kernel.ts";
import { UiEnvironment } from "./ui-environment.ts";
import { ManualUiScheduler } from "./ui-scheduler.ts";
import { UiKeyboard } from "./ui-keyboard.ts";
import type { KeyInput } from "./keyboard.ts";
import { themePalette } from "./theme-palette.ts";

function host(width: number) {
  const scheduler = new ManualUiScheduler(),
    keyboard = new UiKeyboard();
  const renderer = new RecordingRenderer();
  const environment = new UiEnvironment(
    {
      geometry: { read: () => ({ width, height: 200, scale: 1 }), subscribe: () => () => {} },
      preferences: {
        read: () => ({ palette: themePalette("light"), colorScheme: "light", reducedMotion: true }),
        subscribe: () => () => {},
      },
      scheduler,
      keyboard,
      assets: {
        read: () => {
          return fixturePromise(() => {
            throw new Error("No test assets");
          });
        },
      },
      fonts: { ready: async () => {} },
      links: { open: () => {} },
    },
    (root, owner, options) => root.mount(renderer, `target-${String(width)}`, owner, options),
    () => {
      scheduler.dispose();
      keyboard.dispose();
    },
  );
  return { environment, scheduler, renderer };
}

test("mounted trees inherit independent environments and schedule only on their owner", () => {
  const a = host(100),
    b = host(300);
  const child = new TestWidgetNode("text"),
    root = new TestWidgetNode("box").append(child);
  const other = new TestWidgetNode("box");
  const mount = a.environment.mount(root);
  b.environment.mount(other);
  try {
    expect(child.environment).toBe(a.environment);
    expect(other.environment?.services.geometry.read().width).toBe(300);
    child.content({ text: "first" });
    child.content({ text: "second" });
    expect(a.scheduler.pending).toBe(1);
    expect(b.scheduler.pending).toBe(0);
    b.scheduler.flush();
    expect(a.renderer.batches).toHaveLength(0);
    a.scheduler.flush();
    expect(a.renderer.batches).toHaveLength(1);
    child.content({ text: "third" });
    mount.flush();
    expect(a.scheduler.pending).toBe(0);
    mount.unmount();
    expect(child.environment).toBe(null);
    b.environment.mount(root);
    expect(child.environment).toBe(b.environment);
    expect(a.environment.mountedRoots).toBe(0);
    root.dispose();
    expect(b.environment.mountedRoots).toBe(1); // The independent other root.
    expect(b.renderer.unmounts).toHaveLength(1);
  } finally {
    a.environment.dispose();
    b.environment.dispose();
  }
  expect(a.scheduler.pending).toBe(0);
  expect(b.scheduler.pending).toBe(0);
  expect(other.lifecycle).toBe("disposed");
  expect(() => a.environment.mount(new TestWidgetNode("box"))).toThrow("disposed");
});

test("manual scheduler orders work and honors cancellation during a frame", () => {
  const scheduler = new ManualUiScheduler(),
    log: string[] = [];
  scheduler.delay(10, () => {
    log.push("timer");
    scheduler.microtask(() => log.push("microtask"));
  });
  const cancel = scheduler.frame(() => log.push("cancelled"));
  cancel();
  scheduler.frame((time) => {
    log.push(`frame-${String(time)}`);
    scheduler.frame(() => log.push("next-frame"));
  });
  scheduler.advance(10);
  expect(log).toEqual(["timer", "microtask", "frame-10"]);
  scheduler.advance(1);
  expect(log.at(-1)).toBe("next-frame");
  scheduler.frame(() => {
    scheduler.dispose();
  });
  scheduler.frame(() => log.push("late"));
  scheduler.advance(1);
  expect(log.includes("late")).toBe(false);
  expect(scheduler.pending).toBe(0);
});

test("environment keyboard stacks are independent and consume once", () => {
  const a = new UiKeyboard(),
    b = new UiKeyboard();
  let consumed = 0;
  const sample: KeyInput = {
    kind: "down",
    key: "Escape",
    code: "Escape",
    keyCode: 27,
    location: 0,
    repeat: false,
    shift: false,
    alt: false,
    ctrl: false,
    meta: false,
    inText: false,
    composing: false,
    preventDefault() {},
    consume() {
      consumed++;
    },
  };
  const calls: string[] = [];
  const removeBottom = a.push("bottom", () => {
    calls.push("bottom");
  });
  a.push("top", (event) => {
    calls.push("top");
    removeBottom();
    event.consume();
    return true;
  });
  b.push("other", () => {
    calls.push("other");
    return true;
  });
  expect(a.dispatch(sample)).toEqual({ nativeDefault: "suppress", propagation: "stop" });
  expect(calls).toEqual(["top"]);
  expect(consumed).toBe(1);
  expect(b.dispatch(sample)).toEqual({ nativeDefault: "suppress", propagation: "stop" });
  expect(calls).toEqual(["top", "other"]);
  a.dispose();
  b.dispose();
  expect(a.dispatch(sample)).toEqual({ nativeDefault: "allow", propagation: "continue" });
  expect(() => a.push("late", () => {})).toThrow("disposed");
});

test("keyboard tiers preserve transient, semantic, global priority independent of registration order", () => {
  const keyboard = new UiKeyboard();
  const calls: string[] = [];
  const sample: KeyInput = {
    kind: "down",
    key: "x",
    code: "KeyX",
    keyCode: 88,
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
  };
  keyboard.push("transient-early", () => void calls.push("transient"));
  keyboard.push("semantic", () => void calls.push("semantic"), { tier: "semantic" });
  keyboard.push("global-late", () => void calls.push("global"), { tier: "global" });
  keyboard.dispatch(sample);
  expect(calls).toEqual(["transient", "semantic", "global"]);
});

test("keyboard dispatch reports native default and propagation independently", () => {
  const counts = { prevented: 0, stopped: 0, consumed: 0 };
  const sample: KeyInput = {
    kind: "down",
    key: "x",
    code: "KeyX",
    keyCode: 88,
    location: 0,
    repeat: false,
    shift: false,
    alt: false,
    ctrl: false,
    meta: false,
    inText: false,
    composing: false,
    preventDefault: () => void counts.prevented++,
    stopPropagation: () => void counts.stopped++,
    consume: () => void counts.consumed++,
  };
  const preventing = new UiKeyboard();
  preventing.push("prevent", (event) => {
    event.preventDefault();
    event.preventDefault();
  });
  expect(preventing.dispatch(sample)).toEqual({
    nativeDefault: "suppress",
    propagation: "continue",
  });
  expect(counts).toEqual({ prevented: 2, stopped: 0, consumed: 0 });

  const stopping = new UiKeyboard();
  stopping.push("stop", (event) => {
    event.stopPropagation?.();
    event.stopPropagation?.();
  });
  expect(stopping.dispatch(sample)).toEqual({ nativeDefault: "allow", propagation: "stop" });
  expect(counts).toEqual({ prevented: 2, stopped: 2, consumed: 0 });

  const keyboard = new UiKeyboard();
  const calls: string[] = [];
  keyboard.push("bottom", () => void calls.push("bottom"));
  keyboard.push("stop", (event) => {
    calls.push("stop");
    event.stopPropagation?.();
    event.stopPropagation?.();
  });
  keyboard.push("prevent", (event) => {
    calls.push("prevent");
    event.preventDefault();
    event.preventDefault();
  });

  expect(keyboard.dispatch(sample)).toEqual({
    nativeDefault: "suppress",
    propagation: "stop",
  });
  expect(calls).toEqual(["prevent", "stop"]);
  expect(counts).toEqual({ prevented: 4, stopped: 4, consumed: 0 });

  const consuming = new UiKeyboard();
  consuming.push("consume", (event) => {
    event.consume();
    event.consume();
    return true;
  });
  expect(consuming.dispatch(sample)).toEqual({
    nativeDefault: "suppress",
    propagation: "stop",
  });
  expect(counts.consumed).toBe(1);

  const returned = new UiKeyboard();
  returned.push("return-true", () => true);
  expect(returned.dispatch(sample)).toEqual({
    nativeDefault: "suppress",
    propagation: "stop",
  });
  expect(counts.consumed).toBe(2);
});

test("keyboard tier snapshot honors removal and defers reentrant registration", () => {
  const keyboard = new UiKeyboard();
  const calls: string[] = [];
  const sample: KeyInput = {
    kind: "down",
    key: "x",
    code: "KeyX",
    keyCode: 88,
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
  };
  const removeGlobal = keyboard.push("global", () => void calls.push("global"), { tier: "global" });
  keyboard.push("semantic", () => void calls.push("semantic"), { tier: "semantic" });
  keyboard.push("transient", () => {
    calls.push("transient");
    removeGlobal();
    keyboard.push("late", () => void calls.push("late"));
  });
  keyboard.dispatch(sample);
  expect(calls).toEqual(["transient", "semantic"]);
  calls.length = 0;
  keyboard.dispatch(sample);
  expect(calls).toEqual(["late", "transient", "semantic"]);
});

test("environment rejects a host that omits ownership and releases all roots after teardown errors", () => {
  const owner = host(100),
    renderer = new RecordingRenderer();
  const invalid = new UiEnvironment(owner.environment.services, (root) =>
    root.mount(renderer, "invalid"),
  );
  const rejected = new TestWidgetNode("box");
  expect(() => invalid.mount(rejected)).toThrow("owning UI environment");
  expect(rejected.lifecycle).toBe("disposed");
  expect(renderer.unmounts).toHaveLength(1);
  expect(invalid.mountedRoots).toBe(0);
  let released = false;
  const environment = new UiEnvironment(
    owner.environment.services,
    (root, context) => {
      const mounted = root.mount(renderer, "owned", context);
      return {
        flush: () => {
          mounted.flush();
        },
        unmount: () => {
          mounted.unmount();
        },
        dispose: () => {
          mounted.dispose();
          throw new Error("teardown error");
        },
      };
    },
    () => {
      released = true;
    },
  );
  const first = new TestWidgetNode("box"),
    second = new TestWidgetNode("box");
  environment.mount(first);
  environment.mount(second);
  expect(() => {
    environment.dispose();
  }).toThrow(AggregateError);
  expect(first.lifecycle).toBe("disposed");
  expect(second.lifecycle).toBe("disposed");
  expect(environment.mountedRoots).toBe(0);
  expect(released).toBe(true);
  invalid.dispose();
  owner.environment.dispose();
});
