import { describe, expect, test } from "bun:test";
import { FocusScope } from "./focus-scope.ts";

describe("FocusScope", () => {
  test("routes only confirmed focus and ignores stale blur", () => {
    const scope = new FocusScope<object>();
    const a = { root: {}, id: 1 };
    const b = { root: {}, id: 2 };
    const requestA = scope.request(a);
    expect(scope.current()).toBeNull();
    expect(scope.requested()).toEqual(a);
    scope.resolve(requestA, true);
    const requestB = scope.request(b);
    scope.resolve(requestB, true);
    scope.observe(a, false);
    expect(scope.current()).toEqual(b);
    expect(scope.requested()).toBeNull();
  });

  test("a stale host result cannot replace a newer request", () => {
    const scope = new FocusScope<object>();
    const first = scope.request({ root: {}, id: 1 });
    const second = scope.request({ root: {}, id: 2 });
    scope.resolve(first, true);
    expect(scope.current()).toBeNull();
    scope.resolve(second, false);
    expect(scope.current()).toBeNull();
  });

  test("request results are one-shot and external focus invalidates pending results", () => {
    const scope = new FocusScope<object>();
    const requested = scope.request({ root: {}, id: 1 });
    scope.resolve(requested, false);
    scope.resolve(requested, true);
    expect(scope.current()).toBeNull();

    const late = scope.request({ root: {}, id: 2 });
    const external = { root: {}, id: 3 };
    scope.observe(external, true);
    scope.resolve(late, true);
    expect(scope.current()).toEqual(external);
  });

  test("removing a root clears its request and confirmed owner", () => {
    const root = {};
    const scope = new FocusScope<object>();
    scope.request({ root, id: 1 });
    scope.observe({ root, id: 1 }, true);
    scope.removeRoot(root);
    expect(scope.current()).toBeNull();
    expect(scope.requested()).toBeNull();
  });

  test("confirmed-focus receipts distinguish duplicate observation from blur/refocus ABA", () => {
    const root = {};
    const owner = { root, id: 1 };
    const scope = new FocusScope<object>();
    const absent = scope.capture();
    scope.observe(owner, true);
    const first = scope.capture();
    expect(absent.current()).toBe(false);
    expect(first.current()).toBe(true);

    scope.observe(owner, true);
    expect(first.current()).toBe(true);
    scope.observe(owner, false);
    scope.observe(owner, true);

    expect(first.current()).toBe(false);
    expect(scope.capture().current()).toBe(true);
  });
});
