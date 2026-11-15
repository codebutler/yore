import { TestWidgetNode } from "../../gui/internal/test-widget-node.ts";
import { fixturePromise } from "../../std/testing/promise.ts";
import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../gui/widget-kernel.ts";
import type { KeyInput } from "../keyboard.ts";
import { themePalette } from "../theme-palette.ts";
import { UiEnvironment } from "../ui-environment.ts";
import { ManualUiScheduler } from "../ui-scheduler.ts";
import type { RendererInputConfig } from "./types.ts";
import {
  BrowserKeyboardComposition,
  type BrowserKeyboardEventSource,
} from "./browser-keyboard-composition.ts";

class Source extends EventTarget implements BrowserKeyboardEventSource {
  readonly listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
  readonly added: string[] = [];
  readonly removed: string[] = [];
  throwOnAdd = new Set<string>();
  throwOnRemove = new Set<string>();

  override addEventListener(
    type: string,
    callback: EventListenerOrEventListenerObject | null,
  ): void {
    if (!callback) return;
    this.added.push(type);
    if (this.throwOnAdd.has(type)) throw new Error(`add ${type}`);
    let listeners = this.listeners.get(type);
    if (!listeners) this.listeners.set(type, (listeners = new Set()));
    listeners.add(callback);
  }

  override removeEventListener(
    type: string,
    callback: EventListenerOrEventListenerObject | null,
  ): void {
    this.removed.push(type);
    if (this.throwOnRemove.has(type)) throw new Error(`remove ${type}`);
    if (callback) this.listeners.get(type)?.delete(callback);
  }

  fire(type: "keydown" | "keyup" | "blur", event: Event): void {
    for (const listener of Array.from(this.listeners.get(type) ?? [])) {
      if (typeof listener === "function") listener(event as unknown as Event);
      else listener.handleEvent(event as unknown as Event);
    }
  }
}

function blurEvent(target: EventTarget): Event {
  return { type: "blur", target } as Event;
}

function keyEvent(
  kind: "down" | "up",
  options: {
    readonly repeat?: boolean;
    readonly path?: readonly EventTarget[];
    readonly pathRead?: () => void;
    readonly pathError?: Error;
    readonly native?: { prevented: number; stopped: number };
    readonly key?: string;
    readonly code?: string;
    readonly keyCode?: number;
  } = {},
): KeyboardEvent {
  const native = options.native ?? { prevented: 0, stopped: 0 };
  return {
    key: options.key ?? "x",
    code: options.code ?? "KeyX",
    keyCode: options.keyCode ?? 88,
    location: 0,
    repeat: options.repeat ?? false,
    shiftKey: false,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    isComposing: false,
    composedPath: () => {
      options.pathRead?.();
      if (options.pathError) throw options.pathError;
      return [...(options.path ?? [])];
    },
    preventDefault: () => void native.prevented++,
    stopPropagation: () => void native.stopped++,
    type: kind === "down" ? "keydown" : "keyup",
  } as unknown as KeyboardEvent;
}

const semanticInputConfig: RendererInputConfig = {
  keyboardDelivery: "broker",
  tabExecutor: "shared",
  buttonExecutor: { pointer: "shared", key: "shared", programmatic: "shared" },
  checkExecutor: {
    checkbox: { pointer: "shared", key: "shared", programmatic: "shared" },
    radio: { pointer: "shared", key: "shared", programmatic: "shared", arrows: "shared" },
  },
  sliderExecutor: { pointer: "shared", key: "shared" },
  editingExecutor: "shared",
  scrollExecutor: { wheel: "shared", key: "shared", reveal: "shared" },
};

function semanticHost() {
  const source = new Source();
  const composition = new BrowserKeyboardComposition(source);
  const desktop = composition.bindDesktop(() => ({ inText: false }));
  const scheduler = new ManualUiScheduler();
  const renderer = new RecordingRenderer(semanticInputConfig);
  const environment = new UiEnvironment(
    {
      geometry: {
        read: () => ({ width: 320, height: 240, scale: 1 }),
        subscribe: () => () => {},
      },
      preferences: {
        read: () => ({
          palette: themePalette("light"),
          colorScheme: "light",
          reducedMotion: true,
        }),
        subscribe: () => () => {},
      },
      scheduler,
      keyboard: desktop.registrations,
      assets: { read: () => fixturePromise(() => new Uint8Array()) },
      fonts: { ready: async () => {} },
    },
    (root, owner, options) => root.mount(renderer, "browser-keyboard", owner, options),
    () => {
      scheduler.dispose();
    },
  );
  return { source, composition, environment, renderer };
}

test("listener construction failure rolls back the installed listener", () => {
  const source = new Source();
  source.throwOnAdd.add("blur");
  expect(() => new BrowserKeyboardComposition(source)).toThrow("add blur");
  expect(source.added).toEqual(["keydown", "keyup", "blur"]);
  expect(source.removed).toEqual(["keyup", "keydown"]);
  expect(source.listeners.get("keydown")?.size).toBe(0);
  expect(source.listeners.get("keyup")?.size).toBe(0);
});

test("listener construction preserves the add failure while attempting every rollback", () => {
  const source = new Source();
  source.throwOnAdd.add("blur");
  source.throwOnRemove.add("keyup");

  let failure: unknown;
  try {
    new BrowserKeyboardComposition(source);
  } catch (error) {
    failure = error;
  }

  expect(failure).toBeInstanceOf(AggregateError);
  expect((failure as AggregateError).errors.map((error) => String(error))).toEqual([
    "Error: add blur",
    "Error: remove keyup",
  ]);
  expect(source.removed).toEqual(["keyup", "keydown"]);
  expect(source.listeners.get("keydown")?.size).toBe(0);
});

test("unidentified browser key transitions do not reach the desktop router", () => {
  const source = new Source();
  const composition = new BrowserKeyboardComposition(source);
  const desktop = composition.bindDesktop(() => ({ inText: false }));
  const delivered: string[] = [];
  const stopRouting = composition.routeDesktop((sample) => {
    delivered.push(`${sample.kind}:${sample.code}`);
    return composition.ingress.dispatch(sample);
  });
  const native = { prevented: 0, stopped: 0 };
  try {
    source.fire("keydown", keyEvent("down", { key: "", code: "", keyCode: 0, native }));
    source.fire("keyup", keyEvent("up", { key: "", code: "", keyCode: 0, native }));
    expect(delivered).toEqual([]);
    expect(native).toEqual({ prevented: 0, stopped: 0 });
    source.fire("keydown", keyEvent("down"));
    expect(delivered).toEqual(["down:KeyX"]);
  } finally {
    stopRouting();
    desktop.dispose();
    composition.dispose();
  }
});

test("router ingress retains initial local/desktop lanes and text context through repeat/up", () => {
  const source = new Source();
  const composition = new BrowserKeyboardComposition(source);
  const admitted: string[] = [];
  const stopRouting = composition.routeDesktop((sample) => {
    admitted.push(sample.kind);
    return composition.ingress.dispatch(sample);
  });
  let desktopContexts = 0;
  const desktop = composition.bindDesktop(() => {
    desktopContexts++;
    return { inText: false };
  });
  const localTarget = new EventTarget();
  let localContexts = 0;
  const local = composition.bindLocal(localTarget, (_event, path) => {
    localContexts++;
    expect(path).toEqual([localTarget]);
    return { inText: true, inLocalControl: true };
  });
  const deliveries: string[] = [];
  const observe = (owner: string) => (event: KeyInput) => {
    deliveries.push(
      `${owner}:${event.kind}:${String(event.repeat)}:${String(event.inText)}:${String(event.inLocalControl)}`,
    );
  };
  local.registrations.push("local", observe("local"));
  desktop.registrations.push("desktop", observe("desktop"));
  let pathReads = 0;

  source.fire(
    "keydown",
    keyEvent("down", { path: [localTarget], pathRead: () => void pathReads++ }),
  );
  source.fire(
    "keydown",
    keyEvent("down", { repeat: true, pathError: new Error("repeat inspected path") }),
  );
  source.fire("keyup", keyEvent("up", { pathError: new Error("up inspected path") }));

  expect(admitted).toEqual(["down", "down", "up"]);
  stopRouting();
  expect(pathReads).toBe(1);
  expect(localContexts).toBe(1);
  expect(desktopContexts).toBe(0);
  expect(deliveries).toEqual([
    "local:down:false:true:true",
    "desktop:down:false:true:true",
    "local:down:true:true:true",
    "desktop:down:true:true:true",
    "local:up:false:true:true",
    "desktop:up:false:true:true",
  ]);
  composition.dispose();
});

test("remote keyboard ingress keeps one desktop lane through down, repeat and up", () => {
  const composition = new BrowserKeyboardComposition(new Source());
  const desktop = composition.bindDesktop(() => ({ inText: false }));
  const delivered: string[] = [];
  desktop.registrations.push("remote Escape", (event) => {
    delivered.push(`${event.kind}:${String(event.repeat)}`);
  });
  const base = {
    key: "Escape",
    code: "Escape",
    keyCode: 27,
    location: 0,
    composing: false,
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  };
  composition.ingress.dispatch({ ...base, kind: "down", repeat: false }, "remote");
  composition.ingress.dispatch({ ...base, kind: "down", repeat: true }, "remote");
  composition.ingress.dispatch({ ...base, kind: "up", repeat: false }, "remote");
  expect(delivered).toEqual(["down:false", "down:true", "up:false"]);
  composition.dispose();
});

test("window blur clears exact semantic Button and check arms and leaves later samples orphaned", () => {
  const { source, composition, environment, renderer } = semanticHost();
  const button = new TestWidgetNode("button");
  const check = new TestWidgetNode("checkbox").control({ checked: false });
  environment.mount(new TestWidgetNode("column").append(button).append(check));
  const inputs = renderer.mounts[0].inputs;
  const space = { key: " ", code: "Space", keyCode: 32 };

  inputs.observeFocus({ id: button.id, focused: true });
  source.fire("keydown", keyEvent("down", space));
  expect(inputs.heldKeyOperations(button.id)).toHaveLength(1);
  expect(renderer.projectedButtonPressed.at(-1)).toEqual({ id: button.id, pressed: true });
  source.fire("blur", blurEvent(source));
  expect(inputs.heldKeyOperations(button.id)).toEqual([]);
  expect(renderer.projectedButtonPressed.at(-1)).toEqual({ id: button.id, pressed: false });
  const buttonProjectionCount = renderer.projectedButtonPressed.length;
  source.fire("keydown", keyEvent("down", { ...space, repeat: true }));
  source.fire("keyup", keyEvent("up", space));
  expect(renderer.projectedButtonPressed).toHaveLength(buttonProjectionCount);

  inputs.observeFocus({ id: button.id, focused: false });
  inputs.observeFocus({ id: check.id, focused: true });
  source.fire("keydown", keyEvent("down", space));
  expect(inputs.heldKeyOperations(check.id)).toHaveLength(1);
  expect(renderer.projectedCheckPressed.at(-1)).toEqual({ id: check.id, pressed: true });
  source.fire("blur", blurEvent(source));
  expect(inputs.heldKeyOperations(check.id)).toEqual([]);
  expect(renderer.projectedCheckPressed.at(-1)).toEqual({ id: check.id, pressed: false });
  source.fire("keyup", keyEvent("up", space));
  expect(check.state.control.checked).toBe(false);

  environment.dispose();
  composition.dispose();
});

test("local stop preserves monotonic native disposition without desktop delivery", () => {
  const source = new Source();
  const composition = new BrowserKeyboardComposition(source);
  const desktop = composition.bindDesktop(() => ({ inText: false }));
  const target = new EventTarget();
  const local = composition.bindLocal(target, () => ({
    inText: false,
    inLocalControl: true,
  }));
  const calls: string[] = [];
  local.registrations.push("local", (event) => {
    calls.push("local");
    event.preventDefault();
    event.stopPropagation?.();
  });
  desktop.registrations.push("desktop", () => void calls.push("desktop"));
  const native = { prevented: 0, stopped: 0 };

  source.fire("keydown", keyEvent("down", { path: [target], native }));

  expect(calls).toEqual(["local"]);
  expect(native).toEqual({ prevented: 1, stopped: 1 });
  composition.dispose();
});

test("throwing local retirement preserves its captured desktop peer route", () => {
  const source = new Source();
  const composition = new BrowserKeyboardComposition(source);
  const desktop = composition.bindDesktop(() => ({ inText: false }));
  const target = new EventTarget();
  const local = composition.bindLocal(target, () => ({ inText: false }));
  const localDeliveries: string[] = [];
  const desktopDeliveries: string[] = [];
  local.registrations.pushRoute("local", () => ({
    deliver: (event) => void localDeliveries.push(`${event.kind}:${String(event.repeat)}`),
    cancel: () => {
      throw new Error("local cleanup");
    },
  }));
  desktop.registrations.pushRoute("desktop", () => ({
    deliver: (event) => void desktopDeliveries.push(`${event.kind}:${String(event.repeat)}`),
    cancel() {},
  }));

  source.fire("keydown", keyEvent("down", { path: [target] }));
  let retirement: unknown;
  try {
    local.dispose();
  } catch (error) {
    retirement = error;
  }
  expect(retirement).toBeInstanceOf(AggregateError);
  expect((retirement as AggregateError).errors[0]).toEqual(new Error("local cleanup"));
  expect(local.current()).toBe(false);
  source.fire(
    "keydown",
    keyEvent("down", { repeat: true, pathError: new Error("repeat inspected path") }),
  );
  source.fire("keyup", keyEvent("up", { pathError: new Error("up inspected path") }));

  expect(localDeliveries).toEqual(["down:false"]);
  expect(desktopDeliveries).toEqual(["down:false", "down:true", "up:false"]);
  composition.dispose();
});

test("context-provider retirement cannot attribute the outer down to a replacement", () => {
  const source = new Source();
  const composition = new BrowserKeyboardComposition(source);
  const desktop = composition.bindDesktop(() => ({ inText: false }));
  const target = new EventTarget();
  let local!: ReturnType<BrowserKeyboardComposition["bindLocal"]>;
  local = composition.bindLocal(target, () => {
    local.dispose();
    return { inText: false };
  });
  const calls: string[] = [];
  local.registrations.push("old-local", () => void calls.push("old-local"));
  desktop.registrations.push("desktop", () => void calls.push("desktop"));

  source.fire("keydown", keyEvent("down", { path: [target] }));
  expect(calls).toEqual([]);

  const replacement = composition.bindLocal(target, () => ({ inText: true }));
  replacement.registrations.push("new-local", () => void calls.push("new-local"));
  source.fire("keydown", keyEvent("down", { path: [target] }));
  expect(calls).toEqual(["new-local", "desktop"]);
  composition.dispose();
});

test("context-provider nested same-key down or terminal sequence supersedes the outer call", () => {
  for (const terminal of [false, true]) {
    const source = new Source();
    const composition = new BrowserKeyboardComposition(source);
    let nested = false;
    const desktop = composition.bindDesktop(() => {
      if (!nested) {
        nested = true;
        source.fire("keydown", keyEvent("down"));
        if (terminal) source.fire("keyup", keyEvent("up"));
        return { inText: false };
      }
      return { inText: true };
    });
    const deliveries: string[] = [];
    desktop.registrations.push("desktop", (event) => {
      deliveries.push(`${event.kind}:${String(event.repeat)}:${String(event.inText)}`);
    });

    source.fire("keydown", keyEvent("down"));
    source.fire(
      "keydown",
      keyEvent("down", { repeat: true, pathError: new Error("repeat inspected path") }),
    );

    expect(deliveries).toEqual(
      terminal ? ["down:false:true", "up:false:true"] : ["down:false:true", "down:true:true"],
    );
    composition.dispose();
  }
});

test("context-provider blur invalidates the stale outer initial call", () => {
  const source = new Source();
  const composition = new BrowserKeyboardComposition(source);
  let blur = true;
  const desktop = composition.bindDesktop(() => {
    if (blur) {
      blur = false;
      source.fire("blur", blurEvent(source));
    }
    return { inText: false };
  });
  const deliveries: string[] = [];
  desktop.registrations.push("desktop", (event) => deliveries.push(event.kind));

  source.fire("keydown", keyEvent("down"));
  expect(deliveries).toEqual([]);
  source.fire("keydown", keyEvent("down"));
  source.fire("keyup", keyEvent("up"));
  expect(deliveries).toEqual(["down", "up"]);
  composition.dispose();
});

test("capture-phase descendant blur preserves pre-broker and held sequence ownership", () => {
  const source = new Source();
  const composition = new BrowserKeyboardComposition(source);
  const descendant = new EventTarget();
  let chooseContext = true;
  const desktop = composition.bindDesktop(() => {
    if (chooseContext) {
      chooseContext = false;
      source.fire("blur", blurEvent(descendant));
    }
    return { inText: false };
  });
  const deliveries: string[] = [];
  const cancellations: string[] = [];
  desktop.registrations.pushRoute("desktop", () => ({
    deliver: (event) => deliveries.push(`${event.kind}:${String(event.repeat)}`),
    cancel: (reason) => cancellations.push(reason),
  }));

  source.fire("keydown", keyEvent("down"));
  source.fire("blur", blurEvent(descendant));
  source.fire("keydown", keyEvent("down", { repeat: true }));
  source.fire("keyup", keyEvent("up"));

  expect(deliveries).toEqual(["down:false", "down:true", "up:false"]);
  expect(cancellations).toEqual([]);
  composition.dispose();
});

test("blur attempts every captured lane cancellation despite failures", () => {
  const source = new Source();
  const composition = new BrowserKeyboardComposition(source);
  const desktop = composition.bindDesktop(() => ({ inText: false }));
  const target = new EventTarget();
  const local = composition.bindLocal(target, () => ({ inText: false }));
  const cancellations: string[] = [];
  const deliveries: string[] = [];
  const route = (name: string) => () => ({
    deliver: (event: KeyInput) =>
      void deliveries.push(`${name}:${event.kind}:${String(event.repeat)}`),
    cancel: () => {
      cancellations.push(name);
      throw new Error(`${name} cancel`);
    },
  });
  local.registrations.pushRoute("local", route("local"));
  desktop.registrations.pushRoute("desktop", route("desktop"));
  source.fire("keydown", keyEvent("down", { path: [target] }));

  let failure: unknown;
  try {
    source.fire("blur", blurEvent(source));
  } catch (error) {
    failure = error;
  }
  expect(failure).toBeInstanceOf(AggregateError);
  expect(cancellations).toEqual(["local", "desktop"]);
  source.fire("keydown", keyEvent("down", { repeat: true }));
  source.fire("keyup", keyEvent("up"));
  expect(deliveries).toEqual(["local:down:false", "desktop:down:false"]);
  composition.dispose();
});

test("blur cancellation preserves a callback-created same-key replacement", () => {
  const source = new Source();
  const composition = new BrowserKeyboardComposition(source);
  const desktop = composition.bindDesktop(() => ({ inText: false }));
  const deliveries: string[] = [];
  const cancellations: string[] = [];
  let generation = 0;
  desktop.registrations.pushRoute("desktop", () => {
    const owned = ++generation;
    return {
      deliver: (event) => deliveries.push(`${String(owned)}:${event.kind}:${String(event.repeat)}`),
      cancel: (reason) => {
        cancellations.push(`${String(owned)}:${reason}`);
        if (owned === 1) source.fire("keydown", keyEvent("down"));
      },
    };
  });
  source.fire("keydown", keyEvent("down"));

  source.fire("blur", blurEvent(source));
  source.fire("keydown", keyEvent("down", { repeat: true }));
  source.fire("keyup", keyEvent("up"));

  expect(cancellations).toEqual(["1:host-cancelled"]);
  expect(deliveries).toEqual(["1:down:false", "2:down:false", "2:down:true", "2:up:false"]);
  composition.dispose();
});

test("composition disposal attempts both listeners and broker cleanup despite errors", () => {
  const source = new Source();
  const composition = new BrowserKeyboardComposition(source);
  const desktop = composition.bindDesktop(() => ({ inText: false }));
  desktop.registrations.pushRoute("throwing", () => ({
    deliver() {},
    cancel() {
      throw new Error("route cleanup");
    },
  }));
  source.fire("keydown", keyEvent("down"));
  source.throwOnRemove = new Set(["keydown", "keyup"]);

  expect(() => {
    composition.dispose();
  }).toThrow(AggregateError);
  expect(source.removed).toEqual(["keydown", "keyup", "blur"]);
  expect(desktop.current()).toBe(false);
  expect(() => {
    composition.dispose();
  }).not.toThrow();
});

test("two browser keyboard compositions have independent lanes and sequences", () => {
  const firstSource = new Source();
  const secondSource = new Source();
  const first = new BrowserKeyboardComposition(firstSource);
  const second = new BrowserKeyboardComposition(secondSource);
  const firstDesktop = first.bindDesktop(() => ({ inText: false }));
  const secondDesktop = second.bindDesktop(() => ({ inText: true }));
  const calls: string[] = [];
  const cancellations: string[] = [];
  firstDesktop.registrations.pushRoute("first", () => ({
    deliver: (event) => void calls.push(`first:${event.kind}:${String(event.repeat)}`),
    cancel: () => void cancellations.push("first"),
  }));
  secondDesktop.registrations.pushRoute("second", () => ({
    deliver: (event) => void calls.push(`second:${event.kind}:${String(event.repeat)}`),
    cancel: () => void cancellations.push("second"),
  }));

  firstSource.fire("keydown", keyEvent("down"));
  secondSource.fire("keydown", keyEvent("down"));
  firstSource.fire("blur", blurEvent(firstSource));
  secondSource.fire("keydown", keyEvent("down", { repeat: true }));
  expect(calls).toEqual(["first:down:false", "second:down:false", "second:down:true"]);
  expect(cancellations).toEqual(["first"]);
  first.dispose();
  expect(firstDesktop.current()).toBe(false);
  expect(secondDesktop.current()).toBe(true);
  secondSource.fire("keyup", keyEvent("up", { pathError: new Error("up inspected path") }));
  expect(cancellations).toEqual(["first"]);
  second.dispose();
});
