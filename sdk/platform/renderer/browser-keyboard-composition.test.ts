import { expect, test } from "bun:test";
import type { KeyInput } from "../keyboard.ts";
import {
  BrowserKeyboardComposition,
  type BrowserKeyboardEventSource,
} from "./browser-keyboard-composition.ts";

class Source implements BrowserKeyboardEventSource {
  readonly listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
  readonly added: string[] = [];
  readonly removed: string[] = [];
  throwOnAdd = new Set<string>();
  throwOnRemove = new Set<string>();

  addEventListener(type: string, callback: EventListenerOrEventListenerObject | null): void {
    if (!callback) return;
    this.added.push(type);
    if (this.throwOnAdd.has(type)) throw new Error(`add ${type}`);
    let listeners = this.listeners.get(type);
    if (!listeners) this.listeners.set(type, (listeners = new Set()));
    listeners.add(callback);
  }

  removeEventListener(type: string, callback: EventListenerOrEventListenerObject | null): void {
    this.removed.push(type);
    if (this.throwOnRemove.has(type)) throw new Error(`remove ${type}`);
    if (callback) this.listeners.get(type)?.delete(callback);
  }

  fire(type: "keydown" | "keyup", event: KeyboardEvent): void {
    for (const listener of Array.from(this.listeners.get(type) ?? [])) {
      if (typeof listener === "function") listener(event as unknown as Event);
      else listener.handleEvent(event as unknown as Event);
    }
  }
}

function keyEvent(
  kind: "down" | "up",
  options: {
    readonly repeat?: boolean;
    readonly path?: readonly EventTarget[];
    readonly pathRead?: () => void;
    readonly pathError?: Error;
    readonly native?: { prevented: number; stopped: number };
  } = {},
): KeyboardEvent {
  const native = options.native ?? { prevented: 0, stopped: 0 };
  return {
    key: "x",
    code: "KeyX",
    keyCode: 88,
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

test("listener construction failure rolls back the installed listener", () => {
  const source = new Source();
  source.throwOnAdd.add("keyup");
  expect(() => new BrowserKeyboardComposition(source)).toThrow("add keyup");
  expect(source.added).toEqual(["keydown", "keyup"]);
  expect(source.removed).toEqual(["keydown"]);
  expect(source.listeners.get("keydown")?.size).toBe(0);
});

test("initial path selects local then desktop and repeat/up retain that context", () => {
  const source = new Source();
  const composition = new BrowserKeyboardComposition(source);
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
      `${owner}:${event.kind}:${event.repeat}:${event.inText}:${event.inLocalControl}`,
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
    deliver: (event) => void localDeliveries.push(`${event.kind}:${event.repeat}`),
    cancel: () => {
      throw new Error("local cleanup");
    },
  }));
  desktop.registrations.pushRoute("desktop", () => ({
    deliver: (event) => void desktopDeliveries.push(`${event.kind}:${event.repeat}`),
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
      deliveries.push(`${event.kind}:${event.repeat}:${event.inText}`);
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

  expect(() => composition.dispose()).toThrow(AggregateError);
  expect(source.removed).toEqual(["keydown", "keyup"]);
  expect(desktop.current()).toBe(false);
  expect(() => composition.dispose()).not.toThrow();
});

test("two browser keyboard compositions have independent lanes and sequences", () => {
  const firstSource = new Source();
  const secondSource = new Source();
  const first = new BrowserKeyboardComposition(firstSource);
  const second = new BrowserKeyboardComposition(secondSource);
  const firstDesktop = first.bindDesktop(() => ({ inText: false }));
  const secondDesktop = second.bindDesktop(() => ({ inText: true }));
  const calls: string[] = [];
  firstDesktop.registrations.push("first", (event) => calls.push(`first:${event.inText}`));
  secondDesktop.registrations.push("second", (event) => calls.push(`second:${event.inText}`));

  firstSource.fire("keydown", keyEvent("down"));
  secondSource.fire("keydown", keyEvent("down"));
  expect(calls).toEqual(["first:false", "second:true"]);
  first.dispose();
  expect(firstDesktop.current()).toBe(false);
  expect(secondDesktop.current()).toBe(true);
  secondSource.fire("keyup", keyEvent("up", { pathError: new Error("up inspected path") }));
  second.dispose();
});
