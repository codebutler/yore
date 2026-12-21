// Every event a Toolbox widget raises can be unsubscribed: each public
// `onX(handler)` reports the registration it made to `captureSubscriptions`
// (sdk/gui/internal/listeners.ts), and disposing the capture takes it back.
// A framework binding that swaps handlers (the React host) or a view that
// outlives a subscription depends on this. The widgets come from the
// generated designer metadata, so nothing is hand-listed.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { controlTypes } from "./registry.ts";
import { captureSubscriptions, subscribed } from "../../../gui/internal/listeners.ts";
import { bindTestStorage } from "../../../platform/storage-test-fixture.ts";

let releaseStorage = () => {};
beforeAll(() => {
  releaseStorage = bindTestStorage(new Map());
});
afterAll(() => {
  releaseStorage();
});

/** Each `onX` method on the widget's class chain, with the class that declares it. */
function eventMethods(
  widget: object,
): Map<string, { owner: string; method: (...args: never[]) => unknown }> {
  const methods = new Map<string, { owner: string; method: (...args: never[]) => unknown }>();
  for (
    let proto: object | null = Object.getPrototypeOf(widget) as object | null;
    proto && proto !== Object.prototype;
    proto = Object.getPrototypeOf(proto) as object | null
  ) {
    for (const name of Object.getOwnPropertyNames(proto)) {
      if (!/^on[A-Z]/.test(name) || methods.has(name)) continue;
      const value: unknown = Object.getOwnPropertyDescriptor(proto, name)?.value;
      if (typeof value === "function")
        methods.set(name, { owner: proto.constructor.name, method: value });
    }
  }
  return methods;
}

/** `onX` methods whose one registration is legitimately two subscriptions,
 *  both taken back together, with why. */
const TWO_PART = new Map<string, string>([
  ["RichTextEditor.onPaste", "the verdict slot and the kernel's paste event"],
  ["WebView.onLoad", "its load list and the kernel's load event"],
  ["WebView.onMessage", "its message set and the kernel's message event"],
]);

describe("removable events", () => {
  // A fresh widget per method, subscribed twice: the first call must not
  // sweep up wiring the widget installs on first use (a lazy relay), and a
  // handler that registers a subscription of its own shows any onX that
  // calls the handler at once — both belong to the widget, not the caller,
  // and a capture's dispose must not take them (`uncaptured`).
  test("every Toolbox widget's onX is exactly the caller's registration", () => {
    const wrong: string[] = [];
    let checked = 0;
    for (const kind of controlTypes()) {
      const probe = kind.build("run", kind.defaultProps("x1"));
      const methods = eventMethods(probe.widget);
      probe.dispose();
      for (const [name, { owner }] of methods) {
        const key = `${owner}.${name}`;
        const expected = TWO_PART.has(key) ? 2 : 1;
        const instance = kind.build("run", kind.defaultProps("x1"));
        const method = eventMethods(instance.widget).get(name)?.method;
        const counts = [0, 0].map(() => {
          const sub = captureSubscriptions(() => {
            if (method)
              Reflect.apply(method, instance.widget, [
                () => {
                  subscribed(() => {});
                },
              ]);
          });
          return sub.count;
        });
        instance.dispose();
        checked++;
        if (counts.some((count) => count !== expected)) wrong.push(`${key} ${counts.join("/")}`);
      }
    }
    expect(checked).toBeGreaterThan(100);
    expect([...new Set(wrong)].sort()).toEqual([]);
  }, 15_000);
});
