import { afterAll, beforeAll, expect, test } from "bun:test";
import { InteractionTracker } from "../interaction-tracker.ts";
import { trackInteractions } from "./interaction-events.ts";

// A DOM-free stand-in for the pieces `trackInteractions` reads: nodes that
// know their host/parent, and events whose `composedPath()` the test clips
// the way Chromium does for a focus move inside one shadow root.
class FakeNode {
  parentNode: FakeNode | null = null;
  assignedSlot: FakeNode | null = null;
  constructor(readonly name: string) {}
}
class FakeShadowRoot extends FakeNode {
  constructor(readonly host: FakeNode) {
    super("#shadow");
  }
  readonly listeners = new Map<string, Array<(event: Event) => void>>();
  addEventListener(type: string, listener: (event: Event) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  removeEventListener(type: string, listener: (event: Event) => void): void {
    this.listeners.set(
      type,
      (this.listeners.get(type) ?? []).filter((other) => other !== listener),
    );
  }
  hear(type: string, event: Event): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
}

const globals = globalThis as Record<string, unknown>;
const saved = new Map<string, unknown>();
beforeAll(() => {
  for (const [name, value] of Object.entries({
    ShadowRoot: FakeShadowRoot,
    // This native constructor stand-in supplies the exact instanceof identity used by the fixture.
    // oxlint-disable-next-line typescript/no-extraneous-class
    HTMLTextAreaElement: class {},
    // This native constructor stand-in supplies the exact instanceof identity used by the fixture.
    // oxlint-disable-next-line typescript/no-extraneous-class
    HTMLInputElement: class {},
    // This native constructor stand-in supplies the exact instanceof identity used by the fixture.
    // oxlint-disable-next-line typescript/no-extraneous-class
    HTMLElement: class {},
  })) {
    saved.set(name, globals[name]);
    globals[name] = value;
  }
});
afterAll(() => {
  for (const [name, value] of saved) globals[name] = value;
});

function setup() {
  // document > host (a window body) > shadow root > first, second keys.
  const host = new FakeNode("host");
  const shadow = new FakeShadowRoot(host);
  const first = new FakeNode("first");
  const second = new FakeNode("second");
  first.parentNode = shadow;
  second.parentNode = shadow;
  const widgetOf = new Map<unknown, string>([
    [host, "window"],
    [first, "first"],
    [second, "second"],
  ]);
  const documentListeners = new Map<string, Array<(event: Event) => void>>();
  const doc = {
    defaultView: null,
    addEventListener(type: string, listener: (event: Event) => void) {
      documentListeners.set(type, [...(documentListeners.get(type) ?? []), listener]);
    },
    removeEventListener() {},
  } as unknown as Document;
  const tracker = new InteractionTracker<string>();
  const changes: string[][] = [];
  const events = trackInteractions(
    tracker,
    {
      widget: (node) => widgetOf.get(node),
      pressTarget: () => null,
      spacePresses: () => false,
      changed: (keys) => changes.push([...keys].sort()),
    },
    doc,
  );
  const dispatch = (type: string, path: unknown[], relatedTarget: unknown = null) => {
    const event = { composedPath: () => path, relatedTarget } as unknown as Event;
    // The document never hears an event whose path was clipped at the shadow
    // root; the root's own listeners always do.
    if (path[path.length - 1] !== shadow)
      for (const listener of documentListeners.get(type) ?? []) listener(event);
    shadow.hear(type, event);
  };
  return { host, shadow, first, second, tracker, events, changes, dispatch };
}

test("a focus move inside a shadow root is heard there and keeps the host's ancestors focused", () => {
  const { host, shadow, first, second, tracker, events, changes, dispatch } = setup();
  events.watchRoot(shadow);
  // Focus enters from outside: the path runs up through the host.
  dispatch("focusin", [first, shadow, host]);
  expect(tracker.observe("first").focusVisible).toBe(true);
  expect(tracker.observe("window").focusWithin).toBe(true);
  changes.length = 0;
  // The move between the two keys: Chromium ends the path at the shadow root,
  // so only the root hears it.
  dispatch("focusout", [first, shadow], second);
  dispatch("focusin", [second, shadow], first);
  expect(tracker.observe("first").focused).toBe(false);
  expect(tracker.observe("first").focusVisible).toBe(false);
  expect(tracker.observe("second").focusVisible).toBe(true);
  // The window is still focus-within and was not restyled for losing it.
  expect(tracker.observe("window").focusWithin).toBe(true);
  expect(changes).toEqual([["first", "second"]]);
});

test("a focus event heard at the document and at its root counts once", () => {
  const { host, shadow, first, tracker, events, changes, dispatch } = setup();
  events.watchRoot(shadow);
  tracker.focus([], { self: false, textField: false });
  events.expectFocus(false);
  dispatch("focusin", [first, shadow, host]);
  // The request was consumed by the first listener; the second must not
  // re-read it as "no request" and turn the ring on.
  expect(tracker.observe("first").focusVisible).toBe(false);
  expect(changes).toHaveLength(1);
});

test("without a listener in the root, a clipped focus move is lost (the bug watchRoot fixes)", () => {
  const { host, shadow, first, second, tracker, dispatch } = setup();
  dispatch("focusin", [first, shadow, host]);
  dispatch("focusout", [first, shadow], second);
  dispatch("focusin", [second, shadow], first);
  expect(tracker.observe("first").focusVisible).toBe(true);
  expect(tracker.observe("second").focusVisible).toBe(false);
});

test("the stop watchRoot returns ends the root's hearing", () => {
  const { host, shadow, first, second, tracker, events, dispatch } = setup();
  const stop = events.watchRoot(shadow);
  dispatch("focusin", [first, shadow, host]);
  dispatch("focusin", [second, shadow], first);
  expect(tracker.observe("second").focusVisible).toBe(true);
  stop();
  dispatch("focusin", [first, shadow], second);
  expect(tracker.observe("second").focusVisible).toBe(true);
  expect(tracker.observe("first").focusVisible).toBe(false);
});
