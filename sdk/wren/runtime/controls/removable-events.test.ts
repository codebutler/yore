// Every event a Toolbox widget raises can be unsubscribed: each public
// `onX(handler)` reports the registration it made to `captureSubscriptions`
// (sdk/gui/internal/listeners.ts), and disposing the capture takes it back.
// A framework binding that swaps handlers (the React host) or a view that
// outlives a subscription depends on this. The widgets come from the
// generated designer metadata, so nothing is hand-listed.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { controlTypes } from "./registry.ts";
import { captureSubscriptions } from "../../../gui/internal/listeners.ts";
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

describe("removable events", () => {
  test("every Toolbox widget's onX registration can be taken back", () => {
    const missing = new Set<string>();
    let checked = 0;
    for (const kind of controlTypes()) {
      const instance = kind.build("run", kind.defaultProps("x1"));
      for (const [name, { owner, method }] of eventMethods(instance.widget)) {
        const sub = captureSubscriptions(() => {
          Reflect.apply(method, instance.widget, [() => undefined]);
        });
        sub.dispose();
        checked++;
        if (sub.count === 0) missing.add(`${owner}.${name}`);
      }
      instance.dispose();
    }
    expect(checked).toBeGreaterThan(100);
    expect([...missing].sort()).toEqual([]);
  });
});
